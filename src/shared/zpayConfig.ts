import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { firestore } from "#database";
import { env } from "#env";

export type ZpayConfig = { clientId: string; clientSecret: string; webhookSecret: string; salesDiscordWebhookUrl: string };
const empty: ZpayConfig = { clientId: "", clientSecret: "", webhookSecret: "", salesDiscordWebhookUrl: "" };
const key = Buffer.from(hkdfSync("sha256", Buffer.from(env.PANEL_SESSION_KEY, "hex"), Buffer.from("vh00-zpay-config-v1"), Buffer.from("firestore-aes-256-gcm"), 32));

function encrypt(value: ZpayConfig) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return { version: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64"), updatedAt: new Date().toISOString() };
}

function decrypt(data: Record<string, unknown>): ZpayConfig {
    if (data.version !== 1 || typeof data.iv !== "string" || typeof data.tag !== "string" || typeof data.ciphertext !== "string") throw new Error("Configuração ZPay inválida");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(data.iv, "base64"));
    decipher.setAuthTag(Buffer.from(data.tag, "base64"));
    const value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(data.ciphertext, "base64")), decipher.final()]).toString("utf8")) as ZpayConfig;
    if (typeof value.clientId !== "string" || typeof value.clientSecret !== "string" || typeof value.webhookSecret !== "string" || typeof value.salesDiscordWebhookUrl !== "string") throw new Error("Configuração ZPay inválida");
    return value;
}

export async function getZpayConfig(): Promise<ZpayConfig> {
    const snapshot = await firestore.doc("settings/zpay").get();
    const saved = snapshot.exists ? decrypt(snapshot.data()!) : empty;
    return {
        clientId: saved.clientId || env.ZPAY_CLIENT_ID || "",
        clientSecret: saved.clientSecret || env.ZPAY_CLIENT_SECRET || "",
        webhookSecret: saved.webhookSecret || env.ZPAY_WEBHOOK_SECRET || "",
        salesDiscordWebhookUrl: saved.salesDiscordWebhookUrl,
    };
}

export async function saveZpayConfig(changes: Partial<ZpayConfig>) {
    const current = await getZpayConfig();
    const next = { ...current, ...changes };
    await firestore.doc("settings/zpay").set(encrypt(next));
    return next;
}

export function zpayConfigStatus(config: ZpayConfig) {
    return { clientIdConfigured: !!config.clientId, clientSecretConfigured: !!config.clientSecret, webhookSecretConfigured: !!config.webhookSecret, salesDiscordWebhookConfigured: !!config.salesDiscordWebhookUrl };
}
