import { createContainer, Separator } from "@magicyan/discord";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";

export type CartItem = { productId: string; productName: string; offerId: string; label: string; durationDays: number; priceCents: number; clientRoleId: string; downloadChannelId: string; tutorialUrl: string };
export type Cart = { discordId: string; channelId: string; categoryId: string; status: "creating" | "open" | "closing" | "awaiting_payment" | "paid"; items: CartItem[]; couponCode: string | null; messageId?: string; orderId?: string; createdAt?: string; lastActivityAt?: string };
export type CouponData = { type: "percent" | "fixed"; value: number; active: boolean; maxUses: number; uses: number; reserved?: number; expiresAt: string | null };

export const CART_IDLE_MS = 2 * 60 * 60 * 1000;
export function cartIdle(cart: Cart, now = Date.now()) {
    const last = Date.parse(cart.lastActivityAt ?? cart.createdAt ?? "");
    return Number.isFinite(last) && now - last >= CART_IDLE_MS;
}

export function cartTotal(items: CartItem[], coupon?: CouponData | null) {
    const subtotal = items.reduce((sum, item) => sum + item.priceCents, 0);
    const discount = coupon && coupon.active && (!coupon.expiresAt || Date.parse(coupon.expiresAt) > Date.now())
        ? Math.min(Math.max(0, subtotal - 200), coupon.type === "percent" ? Math.floor(subtotal * coupon.value / 100) : coupon.value)
        : 0;
    return { subtotal, discount: Math.max(0, discount), total: Math.max(200, subtotal - Math.max(0, discount)) };
}
export function money(cents: number) { return `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`; }

export function cartMessage(cart: Cart, coupon?: CouponData | null) {
    const total = cartTotal(cart.items, coupon);
    const lines = cart.items.map((item, index) => `${index + 1}. ${item.productName} — ${item.label} — ${money(item.priceCents)}`);
    const emoji = (name: keyof typeof constants.emojis) => ({ id: constants.emojis[name].match(/\d+/)?.[0] });
    const remove = cart.items.map((_, index) => new ButtonBuilder().setCustomId(`shop/remove/${index}`).setLabel(`Remover ${index + 1}`).setEmoji(emoji("recusar")).setStyle(ButtonStyle.Secondary));
    const rows: ActionRowBuilder<ButtonBuilder>[] = [];
    for (let index = 0; index < remove.length; index += 5) rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(remove.slice(index, index + 5)));
    const actions = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("shop/coupon").setLabel("Aplicar cupom").setEmoji(emoji("gifticon")).setStyle(ButtonStyle.Secondary),
        ...(cart.couponCode ? [new ButtonBuilder().setCustomId("shop/coupon-clear").setLabel("Remover cupom").setEmoji(emoji("recusar")).setStyle(ButtonStyle.Secondary)] : []),
        new ButtonBuilder().setCustomId("shop/pay").setLabel("Pagar").setEmoji(emoji("pixicon")).setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId("shop/close").setLabel("Fechar carrinho").setEmoji(emoji("recusar")).setStyle(ButtonStyle.Danger),
    );
    return { flags: "IsComponentsV2" as const, components: [createContainer(0x8fcf78,
        `## ${constants.emojis.carrinho} Seu carrinho\n${lines.join("\n") || "Nenhum item."}`,
        Separator.Default,
        `${constants.emojis.cartaoicon} Resumo${cart.couponCode ? `\nCupom: ${cart.couponCode}` : ""}\nSubtotal: ${money(total.subtotal)}\nDesconto: ${money(total.discount)}\nTotal: **${money(total.total)}**\n\n${constants.emojis.relogio} Fecha após 2 horas sem atividade.${rows.length ? `\n\n${constants.emojis.recusar} Remover itens:` : ""}`,
        ...rows,
        Separator.Default,
        actions,
    )], allowedMentions: { parse: [] as [] } };
}
