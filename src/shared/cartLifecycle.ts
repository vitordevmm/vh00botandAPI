import { firestore } from "#database";
import { cartIdle, type Cart } from "./cart.js";
import { ChannelType, type Guild } from "discord.js";

export type CartCloseReason = "user" | "inactive" | "admin";

export async function deleteOrderCart(discordId: string, orderId: string) {
    const ref = firestore.doc(`carts/${discordId}`);
    await firestore.runTransaction(async transaction => {
        const snapshot = await transaction.get(ref);
        if (snapshot.data()?.orderId === orderId) transaction.delete(ref);
    });
}

export async function closeOpenCart(guild: Guild, discordId: string, channelId: string, reason: CartCloseReason) {
    const ref = firestore.doc(`carts/${discordId}`);
    const cart = await firestore.runTransaction(async transaction => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.data() as Cart | undefined;
        if (!current || current.channelId !== channelId) return null;
        if (current.status === "closing" && reason === "inactive") return current;
        if (current.status !== "open" || (reason === "inactive" && !cartIdle(current))) return null;
        transaction.update(ref, { status: "closing", closedReason: reason, closedAt: new Date().toISOString() });
        return current;
    });
    if (!cart) return false;
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (channel?.type === ChannelType.GuildText) await channel.delete(reason === "inactive" ? "Carrinho inativo por 2 horas" : reason === "admin" ? "Carrinho fechado pela administração" : "Carrinho fechado pelo comprador");
    await ref.delete();
    return true;
}
