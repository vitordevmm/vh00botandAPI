import { createHmac } from "node:crypto";
import { firestore } from "#database";
import { env } from "#env";
import { licenseProfile } from "#shared/licenseProfile.js";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Client } from "discord.js";

const loginSchema = z.object({
    discordId: z.string().regex(/^\d{17,20}$/),
    key: z.string().regex(/^vh00-[a-z0-9]+(?:-[a-z0-9]+)*-[a-f0-9]{36}$/),
    hwid: z.string().trim().min(16).max(512),
});

export function licenseRoutes(app: FastifyInstance, client: Client<true>) {
    app.post("/api/v1/licenses/activate", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const parsed = loginSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Dados inválidos" });
        const { discordId, key, hwid } = parsed.data;
        const hwidHash = createHmac("sha256", env.IDENTIFIER_HASH_KEY).update(`vh00-hwid-v1:${hwid}`).digest("hex");
        const licenseRef = firestore.doc(`licenses/${key}`);
        const userRef = firestore.doc(`users/${discordId}`);
        const result = await firestore.runTransaction(async transaction => {
            const [licenseSnapshot, userSnapshot] = await Promise.all([transaction.get(licenseRef), transaction.get(userRef)]);
            const license = licenseSnapshot.data();
            const user = userSnapshot.data();
            if (!license || license.discordId !== discordId || !user || user.status === "banned") return { status: 401 as const, error: "Key ou conta inválida" };
            if (license.status === "revoked") return { status: 403 as const, error: "Key revogada" };
            if (license.hwidHash && license.hwidHash !== hwidHash) return { status: 403 as const, error: "Key vinculada a outro dispositivo" };
            if (license.status !== "issued" && license.status !== "active") return { status: 403 as const, error: "Key indisponível" };
            const now = new Date();
            if (!Number.isInteger(license.durationDays) || license.durationDays < 1 || license.durationDays > 3650) return { status: 403 as const, error: "Key inválida" };
            if (license.status === "active" && (typeof license.expiresAt !== "string" || typeof license.activatedAt !== "string" || !license.hwidHash)) return { status: 403 as const, error: "Key inválida" };
            const expiresAt = typeof license.expiresAt === "string" ? license.expiresAt : new Date(now.getTime() + license.durationDays * 86_400_000).toISOString();
            if (!Number.isFinite(Date.parse(expiresAt))) return { status: 403 as const, error: "Key inválida" };
            if (Date.parse(expiresAt) <= now.getTime()) return { status: 403 as const, error: "Key expirada" };
            const activatedAt = typeof license.activatedAt === "string" ? license.activatedAt : now.toISOString();
            transaction.update(licenseRef, { status: "active", hwidHash, activatedAt, expiresAt, lastValidatedAt: now.toISOString() });
            transaction.set(userRef, { hwidHashes: [...new Set([...(Array.isArray(user.hwidHashes) ? user.hwidHashes : []), hwidHash])] }, { merge: true });
            return { status: 200 as const, productId: license.productId as string, productName: license.productName as string, expiresAt, activatedAt, savedProfile: { displayName: user.displayName, avatarUrl: user.avatarUrl } };
        });
        if (result.status !== 200) return reply.code(result.status).send({ error: result.error });
        const discordUser = await client.users.fetch(discordId).catch(() => null);
        const profile = licenseProfile(discordId, discordUser, result.savedProfile);
        return reply.send({ valid: true, productId: result.productId, productName: result.productName, expiresAt: result.expiresAt, activatedAt: result.activatedAt, ...profile });
    });
}
