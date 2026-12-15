import { createHmac } from "node:crypto";
import { env } from "#env";
import { firestore } from "#database";
import { defaultVerificationSettings, verificationSettingsSchema } from "#shared/verificationSettings.js";
import { decideVerificationStatus } from "#shared/verificationDecision.js";
import { termsVersion, verificationLanding, verificationPolicy } from "../verificationPage.js";
import type { Client } from "discord.js";
import type { FastifyInstance, FastifyRequest } from "fastify";

export type DiscordUser = { id: string; username: string; global_name?: string | null; avatar?: string | null };
export type VerificationOutcome = { status: "verified" | "review" | "banned" | "pending" | "error"; title: string; body: string };

export function publicVerificationRoutes(app: FastifyInstance) {
    app.get("/verify", (_, reply) => reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(verificationLanding()));
    app.get("/terms", (_, reply) => reply.type("text/html; charset=utf-8").send(verificationPolicy("terms")));
    app.get("/privacy", (_, reply) => reply.type("text/html; charset=utf-8").send(verificationPolicy("privacy")));
    app.get("/refunds", (_, reply) => reply.type("text/html; charset=utf-8").send(verificationPolicy("refunds")));
    app.post<{ Body: { accept?: string } }>("/verify/accept", async (request, reply) => {
        if (request.headers.origin !== new URL(env.PANEL_APP_URL).origin || request.body?.accept !== "yes") {
            return reply.code(403).type("text/html; charset=utf-8").send(verificationLanding());
        }
        request.session.set("publicTermsVersion" as never, termsVersion as never);
        request.session.set("publicTermsAcceptedAt" as never, new Date().toISOString() as never);
        return reply.redirect("/auth/verify");
    });
}

export async function completePublicVerification(client: Client<true>, request: FastifyRequest, user: DiscordUser, acceptedAt: string) {
    const guild = await client.guilds.fetch(env.GUILD_ID);
    const member = await guild.members.fetch(user.id).catch(() => null);
    if (!member) return { status: "error", title: "Entre no servidor primeiro", body: "Sua conta Discord precisa estar no servidor vh00 antes de concluir a verificação." } satisfies VerificationOutcome;

    const ipHash = createHmac("sha256", env.IDENTIFIER_HASH_KEY).update(`vh00-ip-v1:${request.ip}`).digest("hex");
    const userRef = firestore.doc(`users/${user.id}`);
    const [existing, directBan, ipBan, matchingUsers, settingsSnapshot] = await Promise.all([
        userRef.get(),
        firestore.doc(`moderationBans/discord_${user.id}`).get(),
        firestore.doc(`moderationBans/ip_${ipHash}`).get(),
        firestore.collection("users").where("ipHashes", "array-contains", ipHash).limit(20).get(),
        firestore.doc("settings/verification").get(),
    ]);
    const old = existing.data() ?? {};
    const ipHashes = Array.isArray(old.ipHashes) ? [...new Set([...old.ipHashes, ipHash])] : [ipHash];
    const knownOtherAccounts = matchingUsers.docs.some(doc => doc.id !== user.id);
    const allowedSharedIp = Array.isArray(old.approvedSharedIpHashes) && old.approvedSharedIpHashes.includes(ipHash);
    const blockedIp = ipBan.exists && ipBan.data()?.active === true && !(Array.isArray(ipBan.data()?.exceptions) && ipBan.data()?.exceptions.includes(user.id));
    let status: VerificationOutcome["status"] = decideVerificationStatus({
        previousStatus: old.status,
        directBan: directBan.exists && directBan.data()?.active === true,
        blockedIp,
        knownOtherAccounts,
        approvedSharedIp: allowedSharedIp,
    });
    let result = { title: "Conta verificada", body: "Sua conta Discord foi verificada e o cargo foi concedido no servidor vh00." };
    if (status === "banned") result = { title: "Acesso bloqueado", body: "Esta conta está bloqueada no servidor. Se houve um engano, entre em contato com a administração." };
    else if (status === "review") result = { title: "Verificação em análise", body: "Sua conta precisa de revisão manual. Pessoas que compartilham a mesma conexão podem ser autorizadas separadamente pela administração." };
    else {
        const settings = verificationSettingsSchema.safeParse(settingsSnapshot.exists ? settingsSnapshot.data() : defaultVerificationSettings);
        if (!settings.success || !settings.data.verifiedRoleId) {
            status = "pending";
            result = { title: "Aguardando configuração", body: "Sua conta foi identificada, mas o cargo de verificado ainda não foi configurado. Tente novamente mais tarde." };
        } else {
            const role = await guild.roles.fetch(settings.data.verifiedRoleId).catch(() => null);
            if (!role?.editable) {
                status = "pending";
                result = { title: "Verificação indisponível", body: "O bot não consegue conceder o cargo agora. Avise a administração." };
            } else {
                try { await member.roles.add(role, "Verificação pública vh00"); }
                catch {
                    status = "pending";
                    result = { title: "Verificação indisponível", body: "O bot não conseguiu conceder o cargo agora. Avise a administração." };
                }
            }
        }
    }
    const now = new Date().toISOString();
    await userRef.set({
        discordId: user.id,
        displayName: user.global_name || user.username,
        avatarUrl: user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128` : null,
        firstSeenAt: typeof old.firstSeenAt === "string" ? old.firstSeenAt : now,
        lastSeenAt: now,
        ipHashes,
        hwidHashes: Array.isArray(old.hwidHashes) ? old.hwidHashes : [],
        approvedSharedIpHashes: Array.isArray(old.approvedSharedIpHashes) ? old.approvedSharedIpHashes : [],
        status,
        termsVersion,
        termsAcceptedAt: acceptedAt,
    }, { merge: true });

    return { ...result, status } satisfies VerificationOutcome;
}
