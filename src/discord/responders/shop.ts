import { createEvent, createResponder } from "#base";
import { firestore } from "#database";
import { env } from "#env";
import { productConfigSchema, couponSchema } from "#shared/commerce.js";
import { cartIdle, cartMessage, cartTotal, type Cart, type CartItem, type CouponData } from "#shared/cart.js";
import { createContainer, createMediaGallery } from "@magicyan/discord";
import { ResponderType } from "@constatic/base";
import { AttachmentBuilder, ChannelType, ModalBuilder, PermissionFlagsBits, TextInputBuilder, TextInputStyle, ActionRowBuilder, type Guild, type TextChannel } from "discord.js";
import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getZpayConfig } from "#shared/zpayConfig.js";

function privateMessage(message: string) { return { flags: "IsComponentsV2" as const, components: [createContainer(0x8fcf78, message)] }; }
function cartRef(discordId: string) { return firestore.doc(`carts/${discordId}`); }
async function couponFor(cart: Cart) {
    if (!cart.couponCode) return null;
    const snapshot = await firestore.doc(`coupons/${cart.couponCode}`).get();
    return snapshot.exists ? snapshot.data() as CouponData : null;
}
async function loadCart(discordId: string, channelId: string) {
    const snapshot = await cartRef(discordId).get();
    const cart = snapshot.data() as Cart | undefined;
    return cart?.channelId === channelId && cart.status === "open" ? cart : null;
}
async function touchCart(discordId: string, channelId: string) {
    const ref = cartRef(discordId);
    await firestore.runTransaction(async transaction => {
        const snapshot = await transaction.get(ref);
        if (snapshot.data()?.status === "open" && snapshot.data()?.channelId === channelId) transaction.update(ref, { lastActivityAt: new Date().toISOString() });
    });
}
async function closeCart(discordId: string, channelId: string, automatic: boolean, guild: Guild) {
    const ref = cartRef(discordId);
    const cart = await firestore.runTransaction(async transaction => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.data() as Cart | undefined;
        if (!current || current.channelId !== channelId) return null;
        if (current.status === "closing" && automatic) return current;
        if (current.status !== "open" || (automatic && !cartIdle(current))) return null;
        transaction.update(ref, { status: "closing", closedReason: automatic ? "inactive" : "user", closedAt: new Date().toISOString() });
        return current;
    });
    if (!cart) return false;
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (channel?.type === ChannelType.GuildText) await channel.delete(automatic ? "Carrinho inativo por 2 horas" : "Carrinho fechado pelo comprador");
    await ref.delete();
    return true;
}
async function renderCart(guild: Guild, cart: Cart) {
    const channel = await guild.channels.fetch(cart.channelId);
    if (!channel || channel.type !== ChannelType.GuildText) throw new Error("Canal do carrinho indisponível");
    const coupon = await couponFor(cart);
    const previous = cart.messageId ? await channel.messages.fetch(cart.messageId).catch(() => null) : null;
    const message = previous ? await previous.edit(cartMessage(cart, coupon)) : await channel.send(cartMessage(cart, coupon));
    if (message.id !== cart.messageId) await cartRef(cart.discordId).update({ messageId: message.id });
}

createResponder({
    customId: "shop/select/:productId", types: [ResponderType.StringSelect], cache: "cached",
    async run(interaction, { productId }) {
        await interaction.deferReply({ flags: "Ephemeral" });
        if (interaction.guildId !== env.GUILD_ID) return void await interaction.editReply(privateMessage("Servidor inválido."));
        const productSnapshot = await firestore.doc(`products/${productId}`).get();
        const product = productConfigSchema.safeParse(productSnapshot.data());
        const offer = product.success ? product.data.offers.find(item => item.id === interaction.values[0]) : null;
        if (!product.success || !product.data.active || !offer || !product.data.cartCategoryId) return void await interaction.editReply(privateMessage("Opção indisponível."));
        const item: CartItem = { productId, productName: product.data.name, offerId: offer.id, label: offer.label, durationDays: offer.durationDays, priceCents: offer.priceCents, clientRoleId: product.data.clientRoleId, downloadChannelId: product.data.downloadChannelId, tutorialUrl: product.data.tutorialUrl };
        const ref = cartRef(interaction.user.id);
        const existing = (await ref.get()).data() as Cart | undefined;
        if (existing?.status === "open" && existing.channelId) {
            const channel = await interaction.guild!.channels.fetch(existing.channelId).catch(() => null);
            if (channel?.type === ChannelType.GuildText) {
                if (existing.items.length >= 20) return void await interaction.editReply(privateMessage("O carrinho já tem 20 itens."));
                await firestore.runTransaction(async transaction => {
                    const snapshot = await transaction.get(ref);
                    const current = snapshot.data() as Cart | undefined;
                    if (!current || current.status !== "open" || current.items.length >= 20) throw new Error("Carrinho alterado; tente novamente");
                    transaction.update(ref, { items: [...current.items, item], couponCode: null, lastActivityAt: new Date().toISOString() });
                });
                await renderCart(interaction.guild!, (await ref.get()).data() as Cart);
                return void await interaction.editReply(privateMessage(`Item adicionado em <#${channel.id}>.`));
            }
        }
        if (existing?.status === "creating") return void await interaction.editReply(privateMessage("Seu carrinho está sendo criado. Tente novamente em instantes."));
        const guild = interaction.guild!;
        const category = await guild.channels.fetch(product.data.cartCategoryId).catch(() => null);
        if (!category || category.type !== ChannelType.GuildCategory) return void await interaction.editReply(privateMessage("Categoria do carrinho indisponível."));
        try {
            await firestore.runTransaction(async transaction => {
                const snapshot = await transaction.get(ref);
                if (snapshot.exists && ["creating", "open", "awaiting_payment"].includes(snapshot.data()?.status)) throw new Error("Carrinho já existe; tente novamente");
                const now = new Date().toISOString();
                transaction.set(ref, { discordId: interaction.user.id, channelId: "", categoryId: category.id, status: "creating", items: [item], couponCode: null, createdAt: now, lastActivityAt: now });
            });
        } catch { return void await interaction.editReply(privateMessage("Seu carrinho já existe. Tente novamente em instantes.")); }
        try {
            const botMember = await guild.members.fetchMe();
            const channel = await guild.channels.create({ name: `carrinho-${interaction.user.id.slice(-6)}`, type: ChannelType.GuildText, parent: category.id, permissionOverwrites: [
                { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
                { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
                { id: botMember.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ReadMessageHistory] },
            ] });
            await ref.update({ channelId: channel.id, status: "open", lastActivityAt: new Date().toISOString() });
            await renderCart(guild, (await ref.get()).data() as Cart);
            return void await interaction.editReply(privateMessage(`Seu carrinho foi criado em <#${channel.id}>.`));
        } catch (error) {
            await ref.delete();
            throw error;
        }
    },
});

createResponder({
    customId: "shop/remove/:index", types: [ResponderType.Button], cache: "cached",
    async run(interaction, { index }) {
        await interaction.deferReply({ flags: "Ephemeral" });
        const ref = cartRef(interaction.user.id);
        const cart = await loadCart(interaction.user.id, interaction.channelId);
        if (!cart) return void await interaction.editReply(privateMessage("Este carrinho não está aberto para sua conta."));
        const position = Number(index);
        if (!Number.isInteger(position) || position < 0 || position >= cart.items.length) return void await interaction.editReply(privateMessage("Item inválido."));
        try {
            await firestore.runTransaction(async transaction => {
                const snapshot = await transaction.get(ref);
                const current = snapshot.data() as Cart | undefined;
                if (!current || current.status !== "open" || position >= current.items.length) throw new Error("Carrinho alterado");
                transaction.update(ref, { items: current.items.filter((_, i) => i !== position), couponCode: null, lastActivityAt: new Date().toISOString() });
            });
        } catch { return void await interaction.editReply(privateMessage("O carrinho mudou. Tente novamente.")); }
        const updated = (await ref.get()).data() as Cart;
        if (updated.items.length) await renderCart(interaction.guild!, updated);
        else { await ref.delete(); await interaction.channel?.delete().catch(() => undefined); }
        return void await interaction.editReply(privateMessage("Item excluído."));
    },
});

createResponder({
    customId: "shop/coupon", types: [ResponderType.Button], cache: "cached",
    async run(interaction) {
        if (!await loadCart(interaction.user.id, interaction.channelId)) return void await interaction.reply({ ...privateMessage("Este carrinho não está aberto para sua conta."), flags: ["Ephemeral", "IsComponentsV2"] });
        await touchCart(interaction.user.id, interaction.channelId);
        const modal = new ModalBuilder().setCustomId("shop/coupon-submit").setTitle("Aplicar cupom");
        modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId("code").setLabel("Código do cupom").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(24)));
        return void await interaction.showModal(modal);
    },
});

createResponder({
    customId: "shop/coupon-submit", types: [ResponderType.Modal], cache: "cached",
    async run(interaction) {
        await interaction.deferReply({ flags: "Ephemeral" });
        const cart = await loadCart(interaction.user.id, interaction.channelId!);
        if (!cart) return void await interaction.editReply(privateMessage("Carrinho indisponível."));
        const code = interaction.fields.getTextInputValue("code").trim().toUpperCase();
        if (!/^[A-Z0-9-]{3,24}$/.test(code)) return void await interaction.editReply(privateMessage("Cupom inválido."));
        const snapshot = await firestore.doc(`coupons/${code}`).get();
        const coupon = couponSchema.safeParse(snapshot.data());
        const uses = (snapshot.data()?.uses ?? 0) + (snapshot.data()?.reserved ?? 0);
        if (!coupon.success || !coupon.data.active || uses >= coupon.data.maxUses || (coupon.data.expiresAt && Date.parse(coupon.data.expiresAt) <= Date.now())) return void await interaction.editReply(privateMessage("Cupom indisponível."));
        await firestore.runTransaction(async transaction => {
            const ref = cartRef(interaction.user.id);
            const current = await transaction.get(ref);
            if (current.data()?.status !== "open" || current.data()?.channelId !== interaction.channelId) throw new Error("Carrinho alterado");
            transaction.update(ref, { couponCode: code, lastActivityAt: new Date().toISOString() });
        });
        await renderCart(interaction.guild!, (await cartRef(interaction.user.id).get()).data() as Cart);
        return void await interaction.editReply(privateMessage("Cupom aplicado."));
    },
});

createResponder({
    customId: "shop/coupon-clear", types: [ResponderType.Button], cache: "cached",
    async run(interaction) {
        await interaction.deferReply({ flags: "Ephemeral" });
        const cart = await loadCart(interaction.user.id, interaction.channelId);
        if (!cart) return void await interaction.editReply(privateMessage("Carrinho indisponível."));
        await cartRef(interaction.user.id).update({ couponCode: null, lastActivityAt: new Date().toISOString() });
        await renderCart(interaction.guild!, (await cartRef(interaction.user.id).get()).data() as Cart);
        return void await interaction.editReply(privateMessage("Cupom removido."));
    },
});

createResponder({
    customId: "shop/close", types: [ResponderType.Button], cache: "cached",
    async run(interaction) {
        await interaction.deferReply({ flags: "Ephemeral" });
        if (!interaction.guild || !interaction.channelId) return void await interaction.editReply(privateMessage("Carrinho indisponível."));
        const closed = await closeCart(interaction.user.id, interaction.channelId, false, interaction.guild);
        return void await interaction.editReply(privateMessage(closed ? `${constants.emojis.confirmar} Carrinho fechado.` : "Este carrinho não está aberto para sua conta."));
    },
});

createEvent({ name: "Track cart messages", event: "messageCreate", async run(message) {
    if (message.author.bot || message.guildId !== env.GUILD_ID || message.channel.type !== ChannelType.GuildText || !message.channel.name.startsWith("carrinho-")) return;
    await touchCart(message.author.id, message.channelId);
} });

createEvent({ name: "Close inactive carts", event: "clientReady", once: true, async run(client) {
    async function sweep() {
        const snapshot = await firestore.collection("carts").where("status", "in", ["open", "closing"]).limit(100).get();
        const guild = await client.guilds.fetch(env.GUILD_ID);
        for (const doc of snapshot.docs) {
            const cart = doc.data() as Cart;
            if (cart.status === "closing" || (cart.status === "open" && cartIdle(cart))) await closeCart(doc.id, cart.channelId, true, guild).catch(() => undefined);
        }
    }
    await sweep().catch(() => undefined);
    setInterval(() => { void sweep().catch(() => undefined); }, 5 * 60_000);
} });

createResponder({
    customId: "shop/pay", types: [ResponderType.Button], cache: "cached",
    async run(interaction) {
        await interaction.deferReply({ flags: "Ephemeral" });
        const cart = await loadCart(interaction.user.id, interaction.channelId);
        if (!cart || !cart.items.length) return void await interaction.editReply(privateMessage("Carrinho vazio ou indisponível."));
        await touchCart(interaction.user.id, interaction.channelId);
        const productSnapshots = await Promise.all([...new Set(cart.items.map(item => item.productId))].map(id => firestore.doc(`products/${id}`).get()));
        if (productSnapshots.some(snapshot => !snapshot.exists || !snapshot.data()?.active || snapshot.data()?.archivedAt)) return void await interaction.editReply(privateMessage("Um produto do carrinho não está mais disponível. Remova o item antes de pagar."));
        const zpay = await getZpayConfig();
        if (!zpay.clientId || !zpay.clientSecret) return void await interaction.editReply(privateMessage("Pagamento temporariamente indisponível."));
        const coupon = await couponFor(cart);
        if (cart.couponCode && (!coupon || !coupon.active || coupon.uses + (coupon.reserved ?? 0) >= coupon.maxUses || (coupon.expiresAt && Date.parse(coupon.expiresAt) <= Date.now()))) return void await interaction.editReply(privateMessage("Cupom indisponível. Remova ou troque o cupom antes de pagar."));
        let total = cartTotal(cart.items, coupon);
        if (total.total > 200000) return void await interaction.editReply(privateMessage("O total excede o limite do Pix. Divida a compra em pedidos menores."));
        const orderId = randomUUID();
        try {
            await firestore.runTransaction(async transaction => {
                const cartDocument = cartRef(interaction.user.id);
                const snapshot = await transaction.get(cartDocument);
                const current = snapshot.data() as Cart | undefined;
                if (!current || current.status !== "open" || current.channelId !== interaction.channelId || current.couponCode !== cart.couponCode || JSON.stringify(current.items) !== JSON.stringify(cart.items)) throw new Error("Carrinho alterado");
                let couponRef;
                if (current.couponCode) {
                    couponRef = firestore.doc(`coupons/${current.couponCode}`);
                    const couponSnapshot = await transaction.get(couponRef);
                    const currentCoupon = couponSnapshot.data() as CouponData | undefined;
                    if (!currentCoupon?.active || (currentCoupon.uses ?? 0) + (couponSnapshot.data()?.reserved ?? 0) >= currentCoupon.maxUses || (currentCoupon.expiresAt && Date.parse(currentCoupon.expiresAt) <= Date.now())) throw new Error("Cupom indisponível");
                    total = cartTotal(current.items, currentCoupon);
                }
                if (total.total > 200000) throw new Error("Valor acima do limite Pix");
                transaction.create(firestore.doc(`payments/${orderId}`), { orderId, discordId: interaction.user.id, channelId: cart.channelId, items: cart.items, couponCode: cart.couponCode, subtotalCents: total.subtotal, discountCents: total.discount, totalCents: total.total, status: "creating", createdAt: new Date().toISOString(), idempotencyKey: `vh00-${orderId}` });
                transaction.update(cartDocument, { status: "awaiting_payment", orderId });
                if (couponRef) transaction.update(couponRef, { reserved: FieldValue.increment(1) });
            });
        } catch { return void await interaction.editReply(privateMessage("O carrinho mudou. Revise os itens e tente novamente.")); }
        const channel = interaction.channel as TextChannel;
        await channel.setName(`aguardando-pagamento-${orderId.slice(0, 8)}`).catch(() => undefined);
        const headers = { "client-id": zpay.clientId, "client-secret": zpay.clientSecret, "Content-Type": "application/json" };
        let response: Response | null = null;
        try { response = await fetch("https://zpaysolution.com/api/v1/payments", { method: "POST", headers, body: JSON.stringify({ amount: total.total / 100, payerName: interaction.user.username, description: `Pedido vh00 ${orderId}`, idempotencyKey: `vh00-${orderId}` }), signal: AbortSignal.timeout(15000) }); } catch { /* A operação pode ter sido criada. Consultar a mesma referência. */ }
        if (!response?.ok) response = await fetch(`https://zpaysolution.com/api/v1/payments/${encodeURIComponent(`vh00-${orderId}`)}`, { headers, signal: AbortSignal.timeout(10000) }).catch(() => null);
        if (!response?.ok) return void await interaction.editReply(privateMessage("Não foi possível confirmar a criação do Pix. Avise a administração neste canal."));
        const payment = await response.json() as { paymentId?: string; copyPaste?: string; qrCodeBase64?: string; pix?: { copyPaste?: string; qrCodeBase64?: string } };
        const copyPaste = payment.copyPaste ?? payment.pix?.copyPaste;
        const qrBase64 = payment.qrCodeBase64 ?? payment.pix?.qrCodeBase64;
        if (!payment.paymentId || !copyPaste) return void await interaction.editReply(privateMessage("Resposta de pagamento incompleta. Avise a administração."));
        await firestore.runTransaction(async transaction => {
            const ref = firestore.doc(`payments/${orderId}`);
            const snapshot = await transaction.get(ref);
            if (snapshot.data()?.status === "creating") transaction.update(ref, { status: "pending", paymentId: payment.paymentId, pixCode: copyPaste, updatedAt: new Date().toISOString() });
        });
        const qr = qrBase64 ? new AttachmentBuilder(Buffer.from(qrBase64.replace(/^data:image\/png;base64,/, ""), "base64"), { name: "pix.png" }) : null;
        await channel.send({ flags: "IsComponentsV2", components: [createContainer(0x8fcf78, `## ${constants.emojis.pixicon} Pagamento Pix\nPedido: ${orderId}\nTotal: R$ ${(total.total / 100).toFixed(2).replace(".", ",")}\nCopie o código abaixo no aplicativo do seu banco:\n\`\`\`\n${copyPaste}\n\`\`\`\n${constants.emojis.keyicon} A key será enviada na DM após a confirmação.`, ...(qr ? [createMediaGallery("attachment://pix.png")] : []))], files: qr ? [qr] : [], allowedMentions: { parse: [] } });
        return void await interaction.editReply(privateMessage("Pix gerado. Confira o código neste canal."));
    },
});
