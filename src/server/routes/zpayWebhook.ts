import { randomBytes } from "node:crypto";
import { env } from "#env";
import { firestore } from "#database";
import { createContainer } from "@magicyan/discord";
import { ChannelType, WebhookClient, type Client } from "discord.js";
import type { FastifyInstance } from "fastify";
import type { CartItem } from "#shared/cart.js";
import { FieldValue } from "firebase-admin/firestore";
import { createEvent } from "#base";
import { verifyZpaySignature } from "#shared/zpaySignature.js";
import { getZpayConfig } from "#shared/zpayConfig.js";
import { deleteOrderCart } from "#shared/cartLifecycle.js";

type Event = { event: string; data: { id: string; status: string; amount: number; idempotencyKey?: string; paymentMethod?: string } };
export async function deliverPaidOrder(client: Client<true>, orderId: string) {
    const ref = firestore.doc(`payments/${orderId}`);
    const acquired = await firestore.runTransaction(async transaction => {
        const snapshot = await transaction.get(ref);
        const order = snapshot.data();
        if (!order || order.status !== "paid" || order.deliveryStatus === "complete") return false;
        if (order.deliveryStatus === "sending" && Date.now() - Date.parse(order.deliveryStartedAt ?? "") < 60_000) return false;
        transaction.update(ref, { deliveryStatus: "sending", deliveryStartedAt: new Date().toISOString() });
        return true;
    });
    if (!acquired) return;
    const order = (await ref.get()).data()!;
    try {
    const guild = await client.guilds.fetch(env.GUILD_ID);
    const member = await guild.members.fetch(order.discordId);
    const items = order.items as CartItem[];
    const roles = [...new Set(items.map(item => item.clientRoleId).filter(Boolean))];
    for (const id of roles) await member.roles.add(id, "Compra confirmada no vh00");
    const keys = order.keys as { code: string; item: CartItem }[];
    const lines = keys.map(({ code, item }) => `${item.productName} — ${item.label}\nKey: \`${code}\`\nDownload: https://discord.com/channels/${env.GUILD_ID}/${item.downloadChannelId}${item.tutorialUrl ? `\nTutorial: ${item.tutorialUrl}` : ""}`);
    if (!order.dmMessageId) {
        const dm = await member.send({ flags: "IsComponentsV2", components: [createContainer(0x8fcf78, `## ${constants.emojis.confirmar} Compra confirmada\n${lines.join("\n\n")}`)], allowedMentions: { parse: [] } });
        await ref.update({ dmMessageId: dm.id });
    }
    const zpay = await getZpayConfig();
    if (zpay.salesDiscordWebhookUrl && !order.salesLogSentAt) {
        const hook = new WebhookClient({ url: zpay.salesDiscordWebhookUrl });
        try {
            await hook.send({ flags: "IsComponentsV2", components: [createContainer(0x8fcf78, `## Venda confirmada\nPedido: ${orderId}\nComprador: ${order.discordId}\nItens: ${items.length}\nTotal: R$ ${(order.totalCents / 100).toFixed(2).replace(".", ",")}`)], allowedMentions: { parse: [] } });
            await ref.update({ salesLogSentAt: new Date().toISOString() });
        } finally { hook.destroy(); }
    }
    const channel = await guild.channels.fetch(order.channelId).catch(() => null);
    if (channel?.type === ChannelType.GuildText) {
        await channel.send({ flags: "IsComponentsV2", components: [createContainer(0x8fcf78, "Pagamento confirmado. Suas keys e instruções foram enviadas na DM. Este canal fechará em 5 segundos.")], allowedMentions: { parse: [] } });
        await new Promise(resolve => setTimeout(resolve, 5000));
        await channel.delete("Pedido pago e entregue");
    }
    await ref.update({ deliveryStatus: "complete", deliveredAt: new Date().toISOString() });
    await deleteOrderCart(order.discordId, orderId).catch(() => undefined);
    } catch (error) {
        await ref.update({ deliveryStatus: "pending", deliveryErrorAt: new Date().toISOString() });
        throw error;
    }
}

createEvent({ name: "Resume paid deliveries", event: "clientReady", once: true, async run(client) {
    async function resume() {
        const snapshot = await firestore.collection("payments").where("deliveryStatus", "in", ["pending", "sending"]).limit(100).get();
        for (const doc of snapshot.docs) await deliverPaidOrder(client, doc.id).catch(() => undefined);
    }
    await resume().catch(() => undefined);
    setInterval(() => { void resume().catch(() => undefined); }, 60_000);
} });

async function confirmPaidOrder(client: Client<true>, orderId: string, paymentId: string, payment: { status?: string; amount?: number; paymentId?: string; idempotencyKey?: string }) {
    const ref = firestore.doc(`payments/${orderId}`);
    const order = (await ref.get()).data();
    if (!order || payment.status !== "paid" || payment.idempotencyKey !== order.idempotencyKey || Math.round((payment.amount ?? 0) * 100) !== order.totalCents || (order.paymentId && order.paymentId !== paymentId)) return false;
    await firestore.runTransaction(async transaction => {
        const current = await transaction.get(ref);
        const data = current.data();
        if (!data || data.status === "paid") return;
        if (!["creating", "pending", "expired", "failed"].includes(data.status)) throw new Error("Pedido inválido");
        const items = data.items as CartItem[];
        const now = new Date().toISOString();
        const keys = items.map(item => ({ code: `vh00-${item.productId}-${randomBytes(18).toString("hex")}`, item }));
        let couponRef;
        let coupon;
        if (data.couponCode) { couponRef = firestore.doc(`coupons/${data.couponCode}`); coupon = await transaction.get(couponRef); }
        for (const { code, item } of keys) transaction.create(firestore.doc(`licenses/${code}`), { code, discordId: data.discordId, productId: item.productId, productName: item.productName, durationDays: item.durationDays, status: "issued", createdAt: now, activatedAt: null, expiresAt: null, hwidHash: null, source: "zpay", orderId });
        const sold = new Map<string, { count: number; cents: number }>();
        for (const item of items) { const current = sold.get(item.productId) ?? { count: 0, cents: 0 }; sold.set(item.productId, { count: current.count + 1, cents: current.cents + item.priceCents }); }
        for (const [productId, totals] of sold) transaction.update(firestore.doc(`products/${productId}`), { salesCount: FieldValue.increment(totals.count), grossSalesCents: FieldValue.increment(totals.cents) });
        if (couponRef && coupon?.exists) transaction.update(couponRef, { uses: (coupon.data()?.uses ?? 0) + 1, reserved: ["creating", "pending"].includes(data.status) ? Math.max(0, (coupon.data()?.reserved ?? 1) - 1) : coupon.data()?.reserved ?? 0 });
        transaction.update(ref, { status: "paid", paymentId, paidAt: now, keys, deliveryStatus: "pending", hiddenAt: FieldValue.delete() });
    });
    setImmediate(() => { void deliverPaidOrder(client, orderId).catch(() => undefined); });
    return true;
}

export async function reconcileOrder(client: Client<true>, orderId: string) {
    const zpay = await getZpayConfig();
    if (!zpay.clientId || !zpay.clientSecret) return "unavailable";
    const ref = firestore.doc(`payments/${orderId}`);
    const order = (await ref.get()).data();
    if (!order) return "missing";
    if (order.status === "paid") { await deliverPaidOrder(client, orderId); return "paid"; }
    const response = await fetch(`https://zpaysolution.com/api/v1/payments/${encodeURIComponent(order.paymentId ?? order.idempotencyKey)}`, { headers: { "client-id": zpay.clientId, "client-secret": zpay.clientSecret }, signal: AbortSignal.timeout(5000) });
    if (!response.ok) return "unavailable";
    const payment = await response.json() as { status?: string; amount?: number; paymentId?: string; idempotencyKey?: string };
    if (payment.status === "paid" && payment.paymentId && await confirmPaidOrder(client, orderId, payment.paymentId, payment)) return "paid";
    if (payment.status === "expired" || payment.status === "failed") {
        await firestore.runTransaction(async transaction => {
            const current = await transaction.get(ref);
            const data = current.data();
            if (!data || !["creating", "pending"].includes(data.status)) return;
            transaction.update(ref, { status: payment.status, updatedAt: new Date().toISOString() });
            if (data.couponCode) transaction.update(firestore.doc(`coupons/${data.couponCode}`), { reserved: FieldValue.increment(-1) });
        });
    }
    return payment.status ?? "unknown";
}

export function zpayWebhookRoutes(app: FastifyInstance, client: Client<true>) {
    app.register(async scope => {
        scope.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
        scope.post("/api/webhooks/zpay", { bodyLimit: 256 * 1024, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request, reply) => {
            const raw = request.body as Buffer;
            const zpay = await getZpayConfig();
            if (!Buffer.isBuffer(raw) || !verifyZpaySignature(raw, String(request.headers["x-zpay-timestamp"] ?? ""), String(request.headers["x-zpay-signature"] ?? ""), zpay.webhookSecret)) return reply.code(401).send({ error: "Assinatura inválida" });
            let event: Event;
            try { event = JSON.parse(raw.toString("utf8")) as Event; } catch { return reply.code(400).send({ error: "JSON inválido" }); }
            if (!["payment.paid", "payment.expired", "payment.failed"].includes(event.event)) return { ok: true };
            const key = event.data.idempotencyKey;
            if (!key?.startsWith("vh00-")) return reply.code(400).send({ error: "Referência inválida" });
            const orderId = key.slice(5);
            if (!/^[a-f0-9-]{36}$/.test(orderId)) return reply.code(400).send({ error: "Referência inválida" });
            const ref = firestore.doc(`payments/${orderId}`);
            const snapshot = await ref.get();
            const order = snapshot.data();
            if (!order || order.idempotencyKey !== key) return reply.code(404).send({ error: "Pedido não encontrado" });
            if (event.event === "payment.expired" || event.event === "payment.failed") {
                const transitioned = await firestore.runTransaction(async transaction => {
                    const current = await transaction.get(ref);
                    const data = current.data();
                    if (!data || !["creating", "pending"].includes(data.status)) return false;
                    transaction.update(ref, { status: event.event === "payment.expired" ? "expired" : "failed", updatedAt: new Date().toISOString() });
                    if (data.couponCode) transaction.update(firestore.doc(`coupons/${data.couponCode}`), { reserved: FieldValue.increment(-1) });
                    return true;
                });
                if (transitioned) {
                    const guild = await client.guilds.fetch(env.GUILD_ID);
                    const channel = await guild.channels.fetch(order.channelId).catch(() => null);
                    if (channel?.type === ChannelType.GuildText) await channel.send({ flags: "IsComponentsV2", components: [createContainer(0xb95959, "O pagamento não foi concluído. Se quiser tentar novamente, selecione o produto no catálogo.")], allowedMentions: { parse: [] } }).catch(() => undefined);
                    await deleteOrderCart(order.discordId, orderId).catch(() => undefined);
                }
                return { ok: true };
            }
            if (event.data.status !== "paid") return reply.code(400).send({ error: "Estado inválido" });
            if (!["creating", "pending", "paid", "expired", "failed"].includes(order.status)) return reply.code(409).send({ error: "Pedido inválido" });
            if (!zpay.clientId || !zpay.clientSecret) return reply.code(503).send({ error: "Pagamento indisponível" });
            const verification = await fetch(`https://zpaysolution.com/api/v1/payments/${encodeURIComponent(event.data.id)}`, { headers: { "client-id": zpay.clientId, "client-secret": zpay.clientSecret }, signal: AbortSignal.timeout(5000) });
            if (!verification.ok) return reply.code(503).send({ error: "Confirmação indisponível" });
            const payment = await verification.json() as { status?: string; amount?: number; paymentId?: string; idempotencyKey?: string };
            if (!await confirmPaidOrder(client, orderId, event.data.id, payment)) return reply.code(403).send({ error: "Pagamento divergente" });
            return { ok: true };
        });
    });
}
