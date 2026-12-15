import { randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "#env";
import { firestore } from "#database";
import { botSettingsSchema, defaultBotSettings } from "#shared/botSettings.js";
import { defaultGuildSettings, defaultVerificationSettings, guildSettingsSchema, verificationSettingsSchema } from "#shared/verificationSettings.js";
import { verificationMessage } from "#shared/verificationMessage.js";
import { ChannelType } from "discord.js";
import { completePublicVerification, type DiscordUser } from "./publicVerification.js";
import { verificationOutcome, verificationProgress } from "../verificationPage.js";
import { termsVersion } from "../verificationPage.js";
import { z } from "zod";
import type { Client } from "discord.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

function sameString(a: string, b: string) {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}

function authenticated(request: FastifyRequest, reply: FastifyReply) {
    if (request.session.get("userId") !== env.PANEL_OWNER_DISCORD_ID) {
        reply.code(401).send({ error: "Acesso não autorizado" });
        return false;
    }
    return true;
}

function validOrigin(request: FastifyRequest, reply: FastifyReply) {
    if (request.headers.origin !== new URL(env.PANEL_APP_URL).origin) {
        reply.code(403).send({ error: "Origem não autorizada" });
        return false;
    }
    return true;
}

const pendingVerifications = new Map<string, { user: DiscordUser; acceptedAt: string; expiresAt: number }>();

function verificationFailure(reply: FastifyReply, body: string, code = 400) {
    return reply.code(code).type("text/html; charset=utf-8").send(verificationOutcome("Não foi possível verificar", body, "error"));
}

export function adminRoutes(app: FastifyInstance, client: Client<true>) {
    app.addHook("onSend", async (request, reply, payload) => {
        if (request.url.startsWith("/api/admin") || request.url.startsWith("/auth/") || request.url.startsWith("/panel/")) {
            reply.header("Cache-Control", "no-store");
            reply.header("X-Robots-Tag", "noindex, nofollow, noarchive");
        }
        reply.header("X-Content-Type-Options", "nosniff");
        reply.header("X-Frame-Options", "DENY");
        reply.header("Referrer-Policy", "no-referrer");
        return payload;
    });

    app.get("/auth/discord", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request, reply) => {
        const state = randomBytes(24).toString("hex");
        request.session.set("oauthState" as never, state as never);
        request.session.set("oauthFlow" as never, "admin" as never);
        const params = new URLSearchParams({
            client_id: env.DISCORD_CLIENT_ID,
            redirect_uri: `${env.PANEL_PUBLIC_URL}/auth/discord/callback`,
            response_type: "code",
            scope: "identify",
            state,
        });
        return reply.redirect(`https://discord.com/oauth2/authorize?${params}`);
    });

    app.get("/auth/verify", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (request, reply) => {
        if (request.session.get("publicTermsVersion") !== termsVersion || typeof request.session.get("publicTermsAcceptedAt") !== "string") {
            return reply.redirect("/verify");
        }
        const state = randomBytes(24).toString("hex");
        request.session.set("oauthState" as never, state as never);
        request.session.set("oauthFlow" as never, "verify" as never);
        const params = new URLSearchParams({
            client_id: env.DISCORD_CLIENT_ID,
            redirect_uri: `${env.PANEL_PUBLIC_URL}/auth/discord/callback`,
            response_type: "code",
            scope: "identify",
            state,
        });
        return reply.redirect(`https://discord.com/oauth2/authorize?${params}`);
    });

    app.get<{ Querystring: { code?: string; state?: string } }>("/auth/discord/callback", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request, reply) => {
        const expected = request.session.get("oauthState");
        const flow = request.session.get("oauthFlow");
        const acceptedAt = request.session.get("publicTermsAcceptedAt");
        const acceptedVersion = request.session.get("publicTermsVersion");
        request.session.regenerate();
        if (!request.query.code || !request.query.state || typeof expected !== "string" || !sameString(request.query.state, expected) || (flow !== "admin" && flow !== "verify")) {
            if (flow === "verify") return verificationFailure(reply, "A sessão expirou ou o retorno do Discord foi inválido. Tente novamente.");
            return reply.code(400).send({ error: "Estado de autenticação inválido" });
        }

        let user: DiscordUser;
        try {
            const form = new URLSearchParams({
                client_id: env.DISCORD_CLIENT_ID,
                client_secret: env.DISCORD_CLIENT_SECRET,
                grant_type: "authorization_code",
                code: request.query.code,
                redirect_uri: `${env.PANEL_PUBLIC_URL}/auth/discord/callback`,
            });
            const tokenResponse = await fetch("https://discord.com/api/v10/oauth2/token", {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: form,
                signal: AbortSignal.timeout(10_000),
            });
            if (!tokenResponse.ok) throw new Error("Discord token exchange failed");
            const tokenData = await tokenResponse.json() as { access_token: string };
            const userResponse = await fetch("https://discord.com/api/v10/users/@me", {
                headers: { Authorization: `Bearer ${tokenData.access_token}` },
                signal: AbortSignal.timeout(10_000),
            });
            if (!userResponse.ok) throw new Error("Discord identity request failed");
            user = await userResponse.json() as DiscordUser;
            if (!/^\d{17,20}$/.test(user.id)) throw new Error("Invalid Discord identity");
        } catch {
            if (flow === "verify") return verificationFailure(reply, "O Discord não concluiu o login. Tente novamente em instantes.", 502);
            return reply.code(502).send({ error: "Falha no login do Discord" });
        }
        if (flow === "verify") {
            if (acceptedVersion !== termsVersion || typeof acceptedAt !== "string") return verificationFailure(reply, "Aceite os termos para continuar.");
            for (const [key, value] of pendingVerifications) if (value.expiresAt < Date.now()) pendingVerifications.delete(key);
            const nonce = randomBytes(24).toString("hex");
            pendingVerifications.set(nonce, { user, acceptedAt, expiresAt: Date.now() + 5 * 60_000 });
            request.session.set("verifyNonce" as never, nonce as never);
            return reply.type("text/html; charset=utf-8").send(verificationProgress(user, nonce, `https://discord.com/channels/${env.GUILD_ID}`));
        }
        if (!sameString(user.id, env.PANEL_OWNER_DISCORD_ID)) {
            return reply.code(403).send({ error: "Esta conta não tem acesso ao painel" });
        }
        request.session.set("userId" as never, user.id as never);
        return reply.redirect(env.PANEL_APP_URL);
    });

    app.post<{ Body: { nonce?: string } }>("/auth/verify/complete", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (request, reply) => {
        if (!validOrigin(request, reply)) return;
        const nonce = request.body?.nonce;
        const sessionNonce = request.session.get("verifyNonce");
        if (typeof nonce !== "string" || typeof sessionNonce !== "string" || !sameString(nonce, sessionNonce)) {
            return reply.code(400).send({ status: "error", title: "Sessão inválida", body: "Volte e tente entrar com Discord novamente." });
        }
        request.session.delete();
        const pending = pendingVerifications.get(nonce);
        pendingVerifications.delete(nonce);
        if (!pending || pending.expiresAt < Date.now()) {
            return reply.code(400).send({ status: "error", title: "Sessão expirada", body: "Tente entrar com Discord novamente." });
        }
        try {
            return await completePublicVerification(client, request, pending.user, pending.acceptedAt);
        } catch {
            return reply.code(503).send({ status: "error", title: "Verificação indisponível", body: "Não foi possível concluir agora. Tente novamente em instantes." });
        }
    });

    app.post("/auth/logout", async (request, reply) => {
        request.session.delete();
        return reply.send({ ok: true });
    });

    app.get("/api/admin/me", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const user = await client.users.fetch(env.PANEL_OWNER_DISCORD_ID).catch(() => client.users.cache.get(env.PANEL_OWNER_DISCORD_ID));
        const guild = client.guilds.cache.get(env.GUILD_ID);
        return {
            id: env.PANEL_OWNER_DISCORD_ID,
            displayName: user?.displayName ?? "Administrador",
            avatarUrl: user?.displayAvatarURL({ extension: "png", size: 128 }) ?? null,
            guild: {
                name: guild?.name ?? "vh00",
                iconUrl: guild?.iconURL({ extension: "png", size: 128 }) ?? null,
            },
        };
    });

    app.get("/api/admin/overview", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const [licenses, payments, users] = await Promise.all([
            firestore.collection("licenses").count().get(),
            firestore.collection("payments").count().get(),
            firestore.collection("users").count().get(),
        ]);
        return {
            licenses: licenses.data().count,
            payments: payments.data().count,
            users: users.data().count,
            bot: { online: client.isReady(), guilds: client.guilds.cache.size },
        };
    });

    app.get("/api/admin/products", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const snapshot = await firestore.collection("products").orderBy("name").limit(100).get();
        return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    });

    app.post("/api/admin/products", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        const parsed = z.object({ name: z.string().trim().min(2).max(80), slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(48) }).safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Produto inválido" });
        const ref = firestore.doc(`products/${parsed.data.slug}`);
        try {
            await ref.create({ name: parsed.data.name, slug: parsed.data.slug, active: true, createdAt: new Date().toISOString() });
        } catch (error) {
            if (typeof error === "object" && error !== null && "code" in error && error.code === 6) return reply.code(409).send({ error: "Código de produto já usado" });
            throw error;
        }
        return reply.code(201).send({ id: ref.id, name: parsed.data.name, slug: parsed.data.slug, active: true });
    });

    app.get("/api/admin/licenses", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const snapshot = await firestore.collection("licenses").orderBy("createdAt", "desc").limit(100).get();
        return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    });

    app.post("/api/admin/licenses", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        const parsed = z.object({ discordId: z.string().regex(/^\d{17,20}$/), productId: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), durationDays: z.number().int().min(1).max(3650) }).safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Dados da key inválidos" });
        const [user, product] = await Promise.all([firestore.doc(`users/${parsed.data.discordId}`).get(), firestore.doc(`products/${parsed.data.productId}`).get()]);
        if (!user.exists) return reply.code(404).send({ error: "Usuário não encontrado na base" });
        if (!product.exists || product.data()?.active !== true) return reply.code(400).send({ error: "Produto indisponível" });
        const code = `vh00-${parsed.data.productId}-${randomBytes(18).toString("hex")}`;
        const now = new Date().toISOString();
        await firestore.doc(`licenses/${code}`).create({ code, discordId: parsed.data.discordId, productId: parsed.data.productId, productName: product.data()?.name, durationDays: parsed.data.durationDays, status: "issued", createdAt: now, activatedAt: null, expiresAt: null, hwidHash: null, source: "admin" });
        await firestore.collection("audit").add({ action: "license_create", licenseCode: code, targetDiscordId: parsed.data.discordId, at: now, actor: env.PANEL_OWNER_DISCORD_ID });
        return reply.code(201).send({ code });
    });

    app.post<{ Params: { code: string } }>("/api/admin/licenses/:code/revoke", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        if (!/^vh00-[a-z0-9-]+-[a-f0-9]{36}$/.test(request.params.code)) return reply.code(400).send({ error: "Key inválida" });
        const ref = firestore.doc(`licenses/${request.params.code}`);
        const now = new Date().toISOString();
        const exists = await firestore.runTransaction(async transaction => {
            const snapshot = await transaction.get(ref);
            if (!snapshot.exists) return false;
            transaction.update(ref, { status: "revoked", revokedAt: now });
            return true;
        });
        if (!exists) return reply.code(404).send({ error: "Key não encontrada" });
        await firestore.collection("audit").add({ action: "license_revoke", licenseCode: request.params.code, at: now, actor: env.PANEL_OWNER_DISCORD_ID });
        return { ok: true };
    });

    app.get("/api/admin/bot/health", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const guild = client.guilds.cache.get(env.GUILD_ID);
        return {
            connected: client.isReady(),
            uptimeMs: client.uptime ?? null,
            gatewayPingMs: client.ws.ping >= 0 ? Math.round(client.ws.ping) : null,
            guildName: guild?.name ?? null,
            memberCount: guild?.memberCount ?? null,
            channelCount: guild?.channels.cache.size ?? null,
            roleCount: guild ? guild.roles.cache.size - 1 : null,
            measuredAt: new Date().toISOString(),
        };
    });

    app.get("/api/admin/settings/bot", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const snapshot = await firestore.doc("settings/bot").get();
        return botSettingsSchema.parse(snapshot.exists ? snapshot.data() : defaultBotSettings);
    });

    app.put("/api/admin/settings/bot", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const origin = request.headers.origin;
        if (!origin || origin !== new URL(env.PANEL_APP_URL).origin) {
            return reply.code(403).send({ error: "Origem não autorizada" });
        }
        const parsed = botSettingsSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Configuração inválida" });
        await firestore.doc("settings/bot").set(parsed.data);
        return parsed.data;
    });

    app.get("/api/admin/guild-options", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const guild = await client.guilds.fetch(env.GUILD_ID);
        const botMember = await guild.members.fetchMe();
        const [roles, channels] = await Promise.all([guild.roles.fetch(), guild.channels.fetch()]);
        return {
            roles: roles.filter(role => role.id !== guild.id && !role.managed && role.editable).map(role => ({ id: role.id, name: role.name })).sort((a, b) => a.name.localeCompare(b.name)),
            mentionRoles: roles.filter(role => role.id !== guild.id).map(role => ({ id: role.id, name: role.name })),
            mentionChannels: channels.filter(channel => channel !== null).map(channel => ({ id: channel!.id, name: channel!.name })),
            channels: channels.filter(channel => channel?.type === ChannelType.GuildText && channel.permissionsFor(botMember)?.has("SendMessages")).map(channel => {
                if (!channel || channel.type !== ChannelType.GuildText) throw new Error("Canal inválido");
                const parent = channel.parentId ? channels.get(channel.parentId) : null;
                const category = parent?.type === ChannelType.GuildCategory ? parent : null;
                return {
                    id: channel.id,
                    name: channel.name,
                    categoryId: category?.id ?? null,
                    categoryName: category?.name ?? null,
                    categoryPosition: category?.position ?? -1,
                    position: channel.position,
                };
            }).sort((a, b) => a.categoryPosition - b.categoryPosition || a.position - b.position || a.name.localeCompare(b.name)),
        };
    });

    app.get("/api/admin/settings/verification", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const snapshot = await firestore.doc("settings/verification").get();
        return verificationSettingsSchema.parse(snapshot.exists ? snapshot.data() : defaultVerificationSettings);
    });

    app.put("/api/admin/settings/verification", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        const parsed = verificationSettingsSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Configuração inválida" });
        const entrySnapshot = await firestore.doc("settings/guild").get();
        if (parsed.data.verifiedRoleId && entrySnapshot.data()?.entryRoleId === parsed.data.verifiedRoleId) {
            return reply.code(400).send({ error: "O cargo de verificado deve ser diferente do cargo de entrada" });
        }
        const guild = await client.guilds.fetch(env.GUILD_ID);
        const botMember = await guild.members.fetchMe();
        if (parsed.data.verifiedRoleId) {
            const role = await guild.roles.fetch(parsed.data.verifiedRoleId).catch(() => null);
            if (!role || !role.editable) return reply.code(400).send({ error: "Cargo de verificado indisponível para o bot" });
        }
        if (parsed.data.channelId) {
            const channel = await guild.channels.fetch(parsed.data.channelId).catch(() => null);
            if (!channel || channel.type !== ChannelType.GuildText || !channel.permissionsFor(botMember)?.has("SendMessages")) {
                return reply.code(400).send({ error: "Canal indisponível para o bot" });
            }
        }
        await firestore.doc("settings/verification").set(parsed.data);
        return parsed.data;
    });

    app.post("/api/admin/verification/publish", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        const snapshot = await firestore.doc("settings/verification").get();
        const parsed = verificationSettingsSchema.safeParse(snapshot.exists ? snapshot.data() : defaultVerificationSettings);
        if (!parsed.success || !parsed.data.channelId || !parsed.data.verifiedRoleId) {
            return reply.code(400).send({ error: "Defina canal e cargo de verificado antes de publicar" });
        }
        if (new URL(env.PANEL_PUBLIC_URL).hostname === "localhost" || new URL(env.PANEL_PUBLIC_URL).hostname === "127.0.0.1") {
            return reply.code(400).send({ error: "Configure uma URL pública HTTPS antes de publicar para membros" });
        }
        const guild = await client.guilds.fetch(env.GUILD_ID);
        const botMember = await guild.members.fetchMe();
        const channel = await guild.channels.fetch(parsed.data.channelId).catch(() => null);
        if (!channel || channel.type !== ChannelType.GuildText || !channel.permissionsFor(botMember)?.has(["SendMessages", "EmbedLinks"])) {
            return reply.code(400).send({ error: "O bot não pode enviar a mensagem nesse canal" });
        }
        const publicationRef = firestore.doc("settings/verificationPublication");
        const previous = (await publicationRef.get()).data();
        let updated = false;
        let message = previous?.channelId === channel.id && typeof previous.messageId === "string"
            ? await channel.messages.fetch(previous.messageId).catch(() => null)
            : null;
        if (message) {
            message = await message.edit(verificationMessage(parsed.data));
            updated = true;
        } else {
            message = await channel.send(verificationMessage(parsed.data));
        }
        await publicationRef.set({ channelId: channel.id, messageId: message.id, publishedAt: new Date().toISOString() });
        if (previous?.channelId && previous.channelId !== channel.id && typeof previous.messageId === "string") {
            const oldChannel = await guild.channels.fetch(previous.channelId).catch(() => null);
            if (oldChannel?.type === ChannelType.GuildText) {
                await oldChannel.messages.delete(previous.messageId).catch(error => console.error("Falha ao remover mensagem antiga de verificação:", error));
            }
        }
        return { channelId: channel.id, messageId: message.id, updated };
    });

    app.get("/api/admin/settings/guild", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const snapshot = await firestore.doc("settings/guild").get();
        return guildSettingsSchema.parse(snapshot.exists ? snapshot.data() : defaultGuildSettings);
    });

    app.put("/api/admin/settings/guild", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        const parsed = guildSettingsSchema.safeParse(request.body);
        if (!parsed.success || (parsed.data.entryRoleEnabled && !parsed.data.entryRoleId)) {
            return reply.code(400).send({ error: "Selecione um cargo de entrada" });
        }
        if (parsed.data.welcomeEnabled && !parsed.data.welcomeChannelId) {
            return reply.code(400).send({ error: "Selecione um canal de boas-vindas" });
        }
        const verificationSnapshot = await firestore.doc("settings/verification").get();
        if (parsed.data.entryRoleId && verificationSnapshot.data()?.verifiedRoleId === parsed.data.entryRoleId) {
            return reply.code(400).send({ error: "O cargo de entrada deve ser diferente do cargo de verificado" });
        }
        if (parsed.data.entryRoleId) {
            const guild = await client.guilds.fetch(env.GUILD_ID);
            await guild.members.fetchMe();
            const role = await guild.roles.fetch(parsed.data.entryRoleId).catch(() => null);
            if (!role || !role.editable) return reply.code(400).send({ error: "Cargo de entrada indisponível para o bot" });
        }
        if (parsed.data.welcomeChannelId) {
            const guild = await client.guilds.fetch(env.GUILD_ID);
            const botMember = await guild.members.fetchMe();
            const channel = await guild.channels.fetch(parsed.data.welcomeChannelId).catch(() => null);
            if (!channel || channel.type !== ChannelType.GuildText || !channel.permissionsFor(botMember)?.has(["SendMessages", "EmbedLinks"])) {
                return reply.code(400).send({ error: "Canal de boas-vindas indisponível para o bot" });
            }
        }
        await firestore.doc("settings/guild").set(parsed.data);
        return parsed.data;
    });

    app.get("/api/admin/users", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const snapshot = await firestore.collection("users").orderBy("lastSeenAt", "desc").limit(100).get();
        return snapshot.docs.map(doc => {
            const user = doc.data();
            return {
                discordId: doc.id,
                displayName: typeof user.displayName === "string" ? user.displayName : "Conta Discord",
                avatarUrl: typeof user.avatarUrl === "string" ? user.avatarUrl : null,
                status: typeof user.status === "string" ? user.status : "pending",
                firstSeenAt: typeof user.firstSeenAt === "string" ? user.firstSeenAt : null,
                lastSeenAt: typeof user.lastSeenAt === "string" ? user.lastSeenAt : null,
                ipHashCount: Array.isArray(user.ipHashes) ? user.ipHashes.length : 0,
                hwidHashCount: Array.isArray(user.hwidHashes) ? user.hwidHashes.length : 0,
            };
        });
    });

    app.get<{ Params: { id: string } }>("/api/admin/users/:id", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        if (!/^\d{17,20}$/.test(request.params.id)) return reply.code(400).send({ error: "Discord ID inválido" });
        const snapshot = await firestore.doc(`users/${request.params.id}`).get();
        if (!snapshot.exists) return reply.code(404).send({ error: "Usuário não encontrado" });
        const user = snapshot.data()!;
        const ipHashes = Array.isArray(user.ipHashes) ? user.ipHashes.filter((x): x is string => typeof x === "string") : [];
        const hwidHashes = Array.isArray(user.hwidHashes) ? user.hwidHashes.filter((x): x is string => typeof x === "string") : [];
        const linked = await Promise.all(ipHashes.slice(0, 10).map(hash => firestore.collection("users").where("ipHashes", "array-contains", hash).limit(20).get()));
        const linkedAccounts = [...new Set(linked.flatMap(group => group.docs.map(doc => doc.id)))].filter(id => id !== request.params.id);
        return {
            discordId: request.params.id,
            displayName: typeof user.displayName === "string" ? user.displayName : "Conta Discord",
            status: typeof user.status === "string" ? user.status : "pending",
            firstSeenAt: typeof user.firstSeenAt === "string" ? user.firstSeenAt : null,
            lastSeenAt: typeof user.lastSeenAt === "string" ? user.lastSeenAt : null,
            ipHashes, hwidHashes, linkedAccounts,
        };
    });

    app.post<{ Params: { id: string } }>("/api/admin/users/:id/ban", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        if (!/^\d{17,20}$/.test(request.params.id)) return reply.code(400).send({ error: "Discord ID inválido" });
        const parsed = z.object({
            type: z.enum(["discord", "ip", "hwid"]),
            hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
            reason: z.string().trim().min(3).max(300),
        }).safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Dados do ban inválidos" });
        const userRef = firestore.doc(`users/${request.params.id}`);
        const snapshot = await userRef.get();
        if (!snapshot.exists) return reply.code(404).send({ error: "Usuário não encontrado" });
        const user = snapshot.data()!;
        const field = parsed.data.type === "ip" ? "ipHashes" : "hwidHashes";
        if (parsed.data.type !== "discord" && (!parsed.data.hash || !Array.isArray(user[field]) || !user[field].includes(parsed.data.hash))) {
            return reply.code(400).send({ error: "Identificador não pertence a este usuário" });
        }
        const guild = await client.guilds.fetch(env.GUILD_ID);
        await guild.members.ban(request.params.id, { reason: `vh00: ${parsed.data.reason}` });
        const banId = parsed.data.type === "discord" ? `discord_${request.params.id}` : `${parsed.data.type}_${parsed.data.hash}`;
        const now = new Date().toISOString();
        await Promise.all([
            firestore.doc(`moderationBans/${banId}`).set({ active: true, type: parsed.data.type, targetDiscordId: request.params.id, hash: parsed.data.hash ?? null, reason: parsed.data.reason, createdAt: now, createdBy: env.PANEL_OWNER_DISCORD_ID }),
            userRef.set({ status: "banned", bannedAt: now }, { merge: true }),
            firestore.collection("audit").add({ action: "ban", type: parsed.data.type, targetDiscordId: request.params.id, hash: parsed.data.hash ?? null, reason: parsed.data.reason, at: now, actor: env.PANEL_OWNER_DISCORD_ID }),
        ]);
        return { ok: true };
    });

    app.post<{ Params: { id: string } }>("/api/admin/users/:id/approve", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        if (!/^\d{17,20}$/.test(request.params.id)) return reply.code(400).send({ error: "Discord ID inválido" });
        const userRef = firestore.doc(`users/${request.params.id}`);
        const [userSnapshot, settingsSnapshot] = await Promise.all([userRef.get(), firestore.doc("settings/verification").get()]);
        if (!userSnapshot.exists || userSnapshot.data()?.status !== "review") return reply.code(400).send({ error: "Conta não está em revisão" });
        const settings = verificationSettingsSchema.safeParse(settingsSnapshot.data());
        if (!settings.success || !settings.data.verifiedRoleId) return reply.code(400).send({ error: "Cargo de verificado não configurado" });
        const guild = await client.guilds.fetch(env.GUILD_ID);
        const [member, role] = await Promise.all([guild.members.fetch(request.params.id).catch(() => null), guild.roles.fetch(settings.data.verifiedRoleId).catch(() => null)]);
        if (!member || !role?.editable) return reply.code(400).send({ error: "Membro ou cargo indisponível" });
        await member.roles.add(role, "Revisão manual de verificação vh00");
        const ipHashes = Array.isArray(userSnapshot.data()?.ipHashes) ? userSnapshot.data()!.ipHashes : [];
        const now = new Date().toISOString();
        await Promise.all([
            userRef.set({ status: "verified", approvedSharedIpHashes: ipHashes, approvedAt: now }, { merge: true }),
            firestore.collection("audit").add({ action: "approve", targetDiscordId: request.params.id, at: now, actor: env.PANEL_OWNER_DISCORD_ID }),
        ]);
        return { ok: true };
    });
}
