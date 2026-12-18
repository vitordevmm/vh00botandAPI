import { createCommand, createResponder } from "#base";
import { firestore } from "#database";
import { env } from "#env";
import { closeOpenCart } from "#shared/cartLifecycle.js";
import { cartTotal, money, type Cart } from "#shared/cart.js";
import { ResponderType } from "@constatic/base";
import { createContainer, Separator } from "@magicyan/discord";
import { ActionRowBuilder, ApplicationCommandType, ButtonBuilder, ButtonStyle, PermissionFlagsBits, StringSelectMenuBuilder } from "discord.js";

const PAGE_SIZE = 25;
const emoji = (name: keyof typeof constants.emojis) => ({ id: constants.emojis[name].match(/\d+/)?.[0] });
const allowed = (interaction: { guildId: string | null; memberPermissions: Readonly<{ has: (permission: bigint) => boolean }> | null }) => interaction.guildId === env.GUILD_ID && !!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
const notice = (message: string) => ({ flags: "IsComponentsV2" as const, components: [createContainer(0x8fcf78, `${constants.emojis.informacao} ${message}`)], allowedMentions: { parse: [] as [] } });

async function list(page: number, noticeText = "") {
    const snapshot = await firestore.collection("carts").where("status", "in", ["open", "awaiting_payment"]).get();
    const carts = snapshot.docs.map(doc => ({ id: doc.id, cart: doc.data() as Cart }))
        .sort((a, b) => Date.parse(b.cart.lastActivityAt ?? b.cart.createdAt ?? "") - Date.parse(a.cart.lastActivityAt ?? a.cart.createdAt ?? ""));
    const totalPages = Math.max(1, Math.ceil(carts.length / PAGE_SIZE));
    const currentPage = Math.min(Math.max(0, page), totalPages - 1);
    const visible = carts.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
    const menu = visible.length ? new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`cartadmin/select/${currentPage}`).setPlaceholder("Escolha um carrinho para ver os detalhes")
            .addOptions(visible.map(({ id, cart }) => ({
                label: `${cart.status === "open" ? "Aberto" : "Aguardando Pix"} - ${id.slice(-6)}`,
                description: `${cart.items.length} item(ns) · ${money(cartTotal(cart.items).total)}`,
                value: id,
                emoji: emoji("carrinho"),
            }))),
    ) : null;
    const nav = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`cartadmin/list/${currentPage - 1}`).setLabel("Anterior").setEmoji(emoji("relogio")).setStyle(ButtonStyle.Secondary).setDisabled(currentPage === 0),
        new ButtonBuilder().setCustomId(`cartadmin/list/${currentPage}`).setLabel("Atualizar").setEmoji(emoji("configuracaoicon")).setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`cartadmin/list/${currentPage + 1}`).setLabel("Próxima").setEmoji(emoji("relogio")).setStyle(ButtonStyle.Secondary).setDisabled(currentPage >= totalPages - 1),
    );
    return { flags: "IsComponentsV2" as const, components: [createContainer(0x8fcf78,
        `## ${constants.emojis.carrinho} Carrinhos em aberto\n${noticeText ? `${constants.emojis.informacao} ${noticeText}\n` : ""}${constants.emojis.produto} ${carts.length} carrinho(s) · Página ${currentPage + 1} de ${totalPages}`,
        Separator.Default,
        menu ?? `${constants.emojis.informacao} Nenhum carrinho em aberto.`,
        nav,
    )], allowedMentions: { parse: [] as [] } };
}

async function detail(discordId: string, page: number, confirmation = false) {
    if (!/^\d{17,20}$/.test(discordId)) return list(page, "Carrinho inválido.");
    const snapshot = await firestore.doc(`carts/${discordId}`).get();
    const cart = snapshot.data() as Cart | undefined;
    if (!cart || !["open", "awaiting_payment"].includes(cart.status)) return list(page, "Este carrinho já foi fechado.");
    const lastActivity = Date.parse(cart.lastActivityAt ?? cart.createdAt ?? "");
    const lines = cart.items.map((item, index) => `${index + 1}. ${item.productName} — ${item.label} — ${money(item.priceCents)}`).join("\n");
    const status = cart.status === "open" ? "Aberto" : "Aguardando pagamento Pix";
    const actions = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`cartadmin/list/${page}`).setLabel("Voltar à lista").setEmoji(emoji("carrinho")).setStyle(ButtonStyle.Secondary),
        ...(cart.status === "open" ? [new ButtonBuilder().setCustomId(`cartadmin/${confirmation ? "confirm" : "ask"}/${discordId}/${page}`).setLabel(confirmation ? "Confirmar fechamento" : "Fechar carrinho").setEmoji(emoji("recusar")).setStyle(ButtonStyle.Danger)] : []),
    );
    return { flags: "IsComponentsV2" as const, components: [createContainer(0x8fcf78,
        `## ${constants.emojis.carrinho} Detalhes do carrinho\n${constants.emojis.usuarios} Comprador: <@${discordId}>\n${constants.emojis.chaticon} Canal: <#${cart.channelId}>\n${constants.emojis.informacao} Estado: ${status}${Number.isFinite(lastActivity) ? `\n${constants.emojis.relogio} Última atividade: <t:${Math.floor(lastActivity / 1000)}:R>` : ""}`,
        Separator.Default,
        `${constants.emojis.produto} Itens\n${lines || "Nenhum item."}\n\n${constants.emojis.cartaoicon} Total: **${money(cartTotal(cart.items).total)}**${cart.couponCode ? `\nCupom: ${cart.couponCode}` : ""}`,
        ...(confirmation ? [Separator.Default, `${constants.emojis.alertaicon} Confirme o fechamento. O canal será excluído e o comprador perderá este carrinho.`] : []),
        ...(cart.status === "awaiting_payment" ? [Separator.Default, `${constants.emojis.pixicon} O pagamento foi iniciado. Este comando não fecha pedidos aguardando Pix.`] : []),
        actions,
    )], allowedMentions: { parse: [] as [] } };
}

createCommand({
    name: "carrinhos",
    description: "Consulta e fecha carrinhos da loja",
    type: ApplicationCommandType.ChatInput,
    defaultMemberPermissions: PermissionFlagsBits.ManageGuild,
    async run(interaction) {
        if (!allowed(interaction)) return void await interaction.reply({ ...notice("Você precisa da permissão Gerenciar Servidor."), flags: ["Ephemeral", "IsComponentsV2"] });
        await interaction.deferReply({ flags: "Ephemeral" });
        await interaction.editReply(await list(0));
    },
});

createResponder({ customId: "cartadmin/list/:page", types: [ResponderType.Button], cache: "cached", async run(interaction, { page }) {
    if (!allowed(interaction)) return void await interaction.reply({ ...notice("Acesso não autorizado."), flags: ["Ephemeral", "IsComponentsV2"] });
    await interaction.deferUpdate();
    await interaction.editReply(await list(Number(page)));
} });

createResponder({ customId: "cartadmin/select/:page", types: [ResponderType.StringSelect], cache: "cached", async run(interaction, { page }) {
    if (!allowed(interaction)) return void await interaction.reply({ ...notice("Acesso não autorizado."), flags: ["Ephemeral", "IsComponentsV2"] });
    await interaction.deferUpdate();
    await interaction.editReply(await detail(interaction.values[0], Number(page)));
} });

createResponder({ customId: "cartadmin/ask/:discordId/:page", types: [ResponderType.Button], cache: "cached", async run(interaction, { discordId, page }) {
    if (!allowed(interaction)) return void await interaction.reply({ ...notice("Acesso não autorizado."), flags: ["Ephemeral", "IsComponentsV2"] });
    await interaction.deferUpdate();
    await interaction.editReply(await detail(discordId, Number(page), true));
} });

createResponder({ customId: "cartadmin/confirm/:discordId/:page", types: [ResponderType.Button], cache: "cached", async run(interaction, { discordId, page }) {
    if (!allowed(interaction)) return void await interaction.reply({ ...notice("Acesso não autorizado."), flags: ["Ephemeral", "IsComponentsV2"] });
    await interaction.deferUpdate();
    if (!interaction.guild || !/^\d{17,20}$/.test(discordId)) return void await interaction.editReply(notice("Carrinho inválido."));
    const snapshot = await firestore.doc(`carts/${discordId}`).get();
    const cart = snapshot.data() as Cart | undefined;
    if (!cart || cart.status !== "open") return void await interaction.editReply(await list(Number(page), "O carrinho não está mais aberto."));
    const closed = await closeOpenCart(interaction.guild, discordId, cart.channelId, "admin");
    await interaction.editReply(await list(Number(page), closed ? `${constants.emojis.confirmar} Carrinho fechado.` : "O carrinho mudou antes do fechamento."));
} });
