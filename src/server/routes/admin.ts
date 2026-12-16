import { randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "#env";
import { firestore } from "#database";
import { botSettingsSchema, defaultBotSettings } from "#shared/botSettings.js";
import { defaultGuildSettings, defaultVerificationSettings, guildSettingsSchema, verificationSettingsSchema } from "#shared/verificationSettings.js";
import { verificationMessage } from "#shared/verificationMessage.js";
import { productConfigSchema, couponSchema } from "#shared/commerce.js";
import { productMessage } from "#shared/productMessage.js";
import { getZpayConfig, saveZpayConfig, zpayConfigStatus } from "#shared/zpayConfig.js";
import { deliverPaidOrder, reconcileOrder } from "./zpayWebhook.js";
import { createContainer } from "@magicyan/discord";
import { getStorage } from "firebase-admin/storage";
import { randomUUID } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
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
const uploadTickets = new Map<string, { productId: string; expiresAt: number }>();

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
        const downloadProduct = request.session.get("downloadProduct" as never);
        request.session.regenerate();
        if (!request.query.code || !request.query.state || typeof expected !== "string" || !sameString(request.query.state, expected) || (flow !== "admin" && flow !== "verify" && flow !== "download")) {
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
        if (flow === "download") {
            if (typeof downloadProduct !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(downloadProduct)) return reply.code(400).send({ error: "Download inválido" });
            request.session.set("downloadUserId" as never, user.id as never);
            return reply.redirect(`/downloads/${downloadProduct}`);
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

    app.get<{ Querystring: { product?: string } }>("/auth/download", async (request, reply) => {
        const product = request.query.product;
        if (!product || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(product)) return reply.code(400).send({ error: "Produto inválido" });
        const state = randomBytes(24).toString("hex");
        request.session.set("oauthState" as never, state as never);
        request.session.set("oauthFlow" as never, "download" as never);
        request.session.set("downloadProduct" as never, product as never);
        const params = new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, redirect_uri: `${env.PANEL_PUBLIC_URL}/auth/discord/callback`, response_type: "code", scope: "identify", state });
        return reply.redirect(`https://discord.com/oauth2/authorize?${params}`);
    });

    app.get<{ Params: { id: string } }>("/downloads/:id", async (request, reply) => {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(request.params.id)) return reply.code(404).send();
        const discordId = request.session.get("downloadUserId" as never);
        if (typeof discordId !== "string") return reply.redirect(`/auth/download?product=${request.params.id}`);
        const product = (await firestore.doc(`products/${request.params.id}`).get()).data();
        if (!product?.file?.path || !product.clientRoleId || !env.FIREBASE_STORAGE_BUCKET) return reply.code(404).send({ error: "Download indisponível" });
        const guild = await client.guilds.fetch(env.GUILD_ID);
        const member = await guild.members.fetch(discordId).catch(() => null);
        if (!member?.roles.cache.has(product.clientRoleId)) return reply.code(403).send({ error: "Acesso restrito a clientes" });
        const file = getStorage().bucket(env.FIREBASE_STORAGE_BUCKET).file(product.file.path);
        reply.header("Cache-Control", "private, no-store");
        const [url] = await file.getSignedUrl({ version: "v4", action: "read", expires: Date.now() + 5 * 60_000, responseDisposition: `attachment; filename="vh00-${request.params.id}.exe"` });
        return reply.redirect(url);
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

    app.get("/api/admin/zpay", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        return { ...zpayConfigStatus(await getZpayConfig()), paymentWebhookUrl: `${env.PANEL_BACKEND_URL ?? "https://vh00.shardweb.app"}/api/webhooks/zpay` };
    });

    app.put("/api/admin/zpay", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        const parsed = z.object({
            clientId: z.string().regex(/^zpk_[A-Za-z0-9_-]{8,}$/).optional(),
            clientSecret: z.string().regex(/^zsk_[A-Za-z0-9_-]{8,}$/).optional(),
            webhookSecret: z.string().regex(/^zwhsec_[A-Za-z0-9_-]{8,}$/).optional(),
            salesDiscordWebhookUrl: z.union([z.literal(""), z.url({ protocol: /^https$/ }).max(500)]).optional(),
        }).strict().safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Configuração ZPay inválida" });
        if (parsed.data.salesDiscordWebhookUrl) {
            const url = new URL(parsed.data.salesDiscordWebhookUrl);
            if (!(["discord.com", "discordapp.com"].includes(url.hostname) && /^\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]+$/.test(url.pathname) && !url.search && !url.hash)) return reply.code(400).send({ error: "URL de webhook Discord inválida" });
        }
        const config = await saveZpayConfig(parsed.data);
        await firestore.collection("audit").add({ action: "zpay_config_update", fields: Object.keys(parsed.data), at: new Date().toISOString(), actor: env.PANEL_OWNER_DISCORD_ID });
        return { ...zpayConfigStatus(config), paymentWebhookUrl: `${env.PANEL_BACKEND_URL ?? "https://vh00.shardweb.app"}/api/webhooks/zpay` };
    });

    app.post("/api/admin/zpay/test", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        const config = await getZpayConfig();
        if (!config.clientId || !config.clientSecret) return reply.code(400).send({ error: "Configure as chaves da API primeiro" });
        try {
            const response = await fetch("https://zpaysolution.com/api/v1/stats", { headers: { "client-id": config.clientId, "client-secret": config.clientSecret }, signal: AbortSignal.timeout(8000) });
            if (!response.ok) return reply.code(502).send({ error: `ZPay recusou as chaves (${response.status})` });
            return { ok: true };
        } catch { return reply.code(503).send({ error: "Não foi possível consultar a ZPay" }); }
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
            await ref.create({ name: parsed.data.name, slug: parsed.data.slug, title: parsed.data.name, description: "Selecione uma opção para comprar.", footer: "", imageUrl: "", color: "#8fcf78", channelId: "", cartCategoryId: "", clientRoleId: "", downloadChannelId: "", tutorialUrl: "", offers: [], active: false, createdAt: new Date().toISOString(), file: null, salesCount: 0, grossSalesCents: 0 });
        } catch (error) {
            if (typeof error === "object" && error !== null && "code" in error && error.code === 6) return reply.code(409).send({ error: "Código de produto já usado" });
            throw error;
        }
        return reply.code(201).send({ id: ref.id, name: parsed.data.name, slug: parsed.data.slug, active: false });
    });

    app.put<{ Params: { id: string } }>("/api/admin/products/:id", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(request.params.id)) return reply.code(400).send({ error: "Produto inválido" });
        const parsed = productConfigSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: "Configuração inválida" });
        const ref = firestore.doc(`products/${request.params.id}`);
        const snapshot = await ref.get();
        if (!snapshot.exists) return reply.code(404).send({ error: "Produto não encontrado" });
        const guild = await client.guilds.fetch(env.GUILD_ID);
        const botMember = await guild.members.fetchMe();
        if (parsed.data.channelId) {
            const channel = await guild.channels.fetch(parsed.data.channelId).catch(() => null);
            if (!channel || channel.type !== ChannelType.GuildText || !channel.permissionsFor(botMember)?.has(["SendMessages", "ViewChannel"])) return reply.code(400).send({ error: "Canal do produto indisponível" });
        }
        if (parsed.data.cartCategoryId) {
            const category = await guild.channels.fetch(parsed.data.cartCategoryId).catch(() => null);
            if (!category || category.type !== ChannelType.GuildCategory || !category.permissionsFor(botMember)?.has("ManageChannels")) return reply.code(400).send({ error: "Categoria do carrinho indisponível" });
        }
        if (parsed.data.clientRoleId) {
            const role = await guild.roles.fetch(parsed.data.clientRoleId).catch(() => null);
            if (!role?.editable) return reply.code(400).send({ error: "Cargo de cliente indisponível" });
        }
        if (parsed.data.downloadChannelId) {
            const channel = await guild.channels.fetch(parsed.data.downloadChannelId).catch(() => null);
            if (!channel || channel.type !== ChannelType.GuildText || !channel.permissionsFor(botMember)?.has("ViewChannel")) return reply.code(400).send({ error: "Canal de download indisponível" });
            if (parsed.data.clientRoleId) {
                const role = await guild.roles.fetch(parsed.data.clientRoleId).catch(() => null);
                if (!role || !channel.permissionsFor(role)?.has("ViewChannel")) return reply.code(400).send({ error: "O cargo de cliente não pode ver o canal de download" });
            }
        }
        if (parsed.data.active && (!snapshot.data()?.file || !parsed.data.channelId || !parsed.data.cartCategoryId || !parsed.data.clientRoleId || !parsed.data.downloadChannelId)) return reply.code(400).send({ error: "Envie o .exe e configure canais, categoria e cargo antes de ativar" });
        await ref.update({ ...parsed.data, updatedAt: new Date().toISOString() });
        return { id: ref.id, ...snapshot.data(), ...parsed.data };
    });

    app.post<{ Params: { id: string } }>("/api/admin/products/:id/file", { bodyLimit: 250 * 1024 * 1024 }, async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        if (!env.FIREBASE_STORAGE_BUCKET) return reply.code(503).send({ error: "Firebase Storage não configurado" });
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(request.params.id) || request.headers["content-type"] !== "application/octet-stream") return reply.code(400).send({ error: "Arquivo inválido" });
        const ref = firestore.doc(`products/${request.params.id}`);
        if (!(await ref.get()).exists) return reply.code(404).send({ error: "Produto não encontrado" });
        const size = Number(request.headers["content-length"]);
        if (!Number.isInteger(size) || size < 1 || size > 250 * 1024 * 1024) return reply.code(413).send({ error: "O .exe deve ter até 250 MB" });
        const path = `products/${request.params.id}/${randomUUID()}.exe`;
        const file = getStorage().bucket(env.FIREBASE_STORAGE_BUCKET).file(path);
        const input = request.body as Readable;
        let received = 0;
        try {
            await pipeline(input, new Transform({ transform(chunk: Buffer, _encoding, callback) { received += chunk.length; callback(received <= size ? null : new Error("Arquivo maior que o declarado"), chunk); } }), file.createWriteStream({ resumable: false, contentType: "application/vnd.microsoft.portable-executable", validation: "crc32c" }));
            if (received !== size) throw new Error("Tamanho incompleto");
            const previous = (await ref.get()).data()?.file?.path;
            await ref.update({ file: { path, size, uploadedAt: new Date().toISOString() }, updatedAt: new Date().toISOString() });
            if (typeof previous === "string") await getStorage().bucket(env.FIREBASE_STORAGE_BUCKET).file(previous).delete({ ignoreNotFound: true }).catch(() => undefined);
            return { ok: true, size };
        } catch {
            await file.delete({ ignoreNotFound: true }).catch(() => undefined);
            return reply.code(500).send({ error: "Falha ao enviar arquivo" });
        }
    });

    app.post<{ Params: { id: string } }>("/api/admin/products/:id/upload-ticket", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        if (!env.FIREBASE_STORAGE_BUCKET) return reply.code(503).send({ error: "Firebase Storage não configurado" });
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(request.params.id) || !(await firestore.doc(`products/${request.params.id}`).get()).exists) return reply.code(404).send({ error: "Produto não encontrado" });
        for (const [key, value] of uploadTickets) if (value.expiresAt < Date.now()) uploadTickets.delete(key);
        const token = randomBytes(32).toString("hex");
        uploadTickets.set(token, { productId: request.params.id, expiresAt: Date.now() + 5 * 60_000 });
        return { url: `${env.PANEL_BACKEND_URL ?? "https://vh00.shardweb.app"}/api/uploads/products/${request.params.id}`, token };
    });

    app.options<{ Params: { id: string } }>("/api/uploads/products/:id", async (request, reply) => {
        if (request.headers.origin !== new URL(env.PANEL_APP_URL).origin) return reply.code(403).send();
        return reply.header("Access-Control-Allow-Origin", request.headers.origin).header("Access-Control-Allow-Methods", "POST, OPTIONS").header("Access-Control-Allow-Headers", "Content-Type, X-VH00-Upload-Token").code(204).send();
    });
    app.post<{ Params: { id: string } }>("/api/uploads/products/:id", { bodyLimit: 250 * 1024 * 1024 }, async (request, reply) => {
        if (request.headers.origin !== new URL(env.PANEL_APP_URL).origin) return reply.code(403).send({ error: "Origem não autorizada" });
        reply.header("Access-Control-Allow-Origin", new URL(env.PANEL_APP_URL).origin);
        const token = request.headers["x-vh00-upload-token"];
        if (typeof token !== "string") return reply.code(401).send({ error: "Envio expirado" });
        const ticket = uploadTickets.get(token);
        if (!ticket || ticket.productId !== request.params.id || ticket.expiresAt < Date.now()) return reply.code(401).send({ error: "Envio expirado" });
        uploadTickets.delete(token);
        if (!env.FIREBASE_STORAGE_BUCKET || request.headers["content-type"] !== "application/octet-stream") return reply.code(400).send({ error: "Arquivo inválido" });
        const size = Number(request.headers["content-length"]);
        if (!Number.isInteger(size) || size < 1 || size > 250 * 1024 * 1024) return reply.code(413).send({ error: "O .exe deve ter até 250 MB" });
        const ref = firestore.doc(`products/${request.params.id}`);
        const path = `products/${request.params.id}/${randomUUID()}.exe`;
        const file = getStorage().bucket(env.FIREBASE_STORAGE_BUCKET).file(path);
        let received = 0;
        try {
            await pipeline(request.body as Readable, new Transform({ transform(chunk: Buffer, _encoding, callback) { received += chunk.length; callback(received <= size ? null : new Error("Arquivo maior que o declarado"), chunk); } }), file.createWriteStream({ resumable: false, contentType: "application/vnd.microsoft.portable-executable", validation: "crc32c" }));
            if (received !== size) throw new Error("Tamanho incompleto");
            const previous = (await ref.get()).data()?.file?.path;
            await ref.update({ file: { path, size, uploadedAt: new Date().toISOString() }, updatedAt: new Date().toISOString() });
            if (typeof previous === "string") await getStorage().bucket(env.FIREBASE_STORAGE_BUCKET).file(previous).delete({ ignoreNotFound: true }).catch(() => undefined);
            return { ok: true, size };
        } catch {
            await file.delete({ ignoreNotFound: true }).catch(() => undefined);
            return reply.code(500).send({ error: "Falha ao enviar arquivo" });
        }
    });

    app.post<{ Params: { id: string } }>("/api/admin/products/:id/publish", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        const ref = firestore.doc(`products/${request.params.id}`);
        const snapshot = await ref.get();
        const product = productConfigSchema.safeParse(snapshot.data());
        if (!product.success || !product.data.active || !snapshot.data()?.file) return reply.code(400).send({ error: "Produto incompleto ou inativo" });
        const guild = await client.guilds.fetch(env.GUILD_ID);
        const channel = await guild.channels.fetch(product.data.channelId).catch(() => null);
        if (!channel || channel.type !== ChannelType.GuildText) return reply.code(400).send({ error: "Canal indisponível" });
        const old = snapshot.data()?.publication;
        const previous = old?.channelId === channel.id && typeof old?.messageId === "string" ? await channel.messages.fetch(old.messageId).catch(() => null) : null;
        const message = previous ? await previous.edit(productMessage(request.params.id, product.data)) : await channel.send(productMessage(request.params.id, product.data));
        const downloadChannel = await guild.channels.fetch(product.data.downloadChannelId).catch(() => null);
        if (!downloadChannel || downloadChannel.type !== ChannelType.GuildText) return reply.code(400).send({ error: "Canal de download indisponível" });
        const downloadLink = `${env.PANEL_PUBLIC_URL}/downloads/${request.params.id}`;
        const downloadPayload = { flags: "IsComponentsV2" as const, components: [createContainer(0x8fcf78, `## ${product.data.name}\n[Baixar a versão atual](${downloadLink})${product.data.tutorialUrl ? `\n[Tutorial](${product.data.tutorialUrl})` : ""}`)], allowedMentions: { parse: [] as [] } };
        const oldDownload = snapshot.data()?.downloadPublication;
        const downloadPrevious = oldDownload?.channelId === downloadChannel.id && typeof oldDownload?.messageId === "string" ? await downloadChannel.messages.fetch(oldDownload.messageId).catch(() => null) : null;
        const downloadMessage = downloadPrevious ? await downloadPrevious.edit(downloadPayload) : await downloadChannel.send(downloadPayload);
        await ref.update({ publication: { channelId: channel.id, messageId: message.id, publishedAt: new Date().toISOString() }, downloadPublication: { channelId: downloadChannel.id, messageId: downloadMessage.id } });
        return { updated: !!previous };
    });

    app.get("/api/admin/coupons", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const snapshot = await firestore.collection("coupons").limit(100).get();
        return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    });
    app.get("/api/admin/payments", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        const snapshot = await firestore.collection("payments").orderBy("createdAt", "desc").limit(100).get();
        return snapshot.docs.map(doc => {
            const data = doc.data();
            return { orderId: doc.id, discordId: data.discordId, items: data.items, subtotalCents: data.subtotalCents, discountCents: data.discountCents, totalCents: data.totalCents, status: data.status, createdAt: data.createdAt, paidAt: data.paidAt ?? null, deliveryStatus: data.deliveryStatus ?? null };
        });
    });
    app.get<{ Params: { id: string } }>("/api/admin/payments/:id", async (request, reply) => {
        if (!authenticated(request, reply)) return;
        if (!/^[a-f0-9-]{36}$/.test(request.params.id)) return reply.code(400).send({ error: "Pedido inválido" });
        const snapshot = await firestore.doc(`payments/${request.params.id}`).get();
        if (!snapshot.exists) return reply.code(404).send({ error: "Pedido não encontrado" });
        const order = snapshot.data()!;
        return { orderId: snapshot.id, discordId: order.discordId, status: order.status, deliveryStatus: order.deliveryStatus ?? null, keys: order.keys ?? [], items: order.items, totalCents: order.totalCents, createdAt: order.createdAt, paidAt: order.paidAt ?? null };
    });
    app.post<{ Params: { id: string } }>("/api/admin/payments/:id/deliver", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        if (!/^[a-f0-9-]{36}$/.test(request.params.id)) return reply.code(400).send({ error: "Pedido inválido" });
        const snapshot = await firestore.doc(`payments/${request.params.id}`).get();
        if (snapshot.data()?.status !== "paid") return reply.code(400).send({ error: "Pedido ainda não foi pago" });
        try { await deliverPaidOrder(client, request.params.id); } catch { return reply.code(503).send({ error: "Entrega falhou. Verifique a DM e as permissões do bot." }); }
        return { ok: true };
    });
    app.post<{ Params: { id: string } }>("/api/admin/payments/:id/reconcile", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        if (!/^[a-f0-9-]{36}$/.test(request.params.id)) return reply.code(400).send({ error: "Pedido inválido" });
        try { return { status: await reconcileOrder(client, request.params.id) }; }
        catch { return reply.code(503).send({ error: "Consulta da ZPay indisponível" }); }
    });
    app.put<{ Params: { code: string } }>("/api/admin/coupons/:code", async (request, reply) => {
        if (!authenticated(request, reply) || !validOrigin(request, reply)) return;
        const parsed = couponSchema.safeParse(request.body);
        if (!parsed.success || parsed.data.code !== request.params.code) return reply.code(400).send({ error: "Cupom inválido" });
        const ref = firestore.doc(`coupons/${parsed.data.code}`);
        const old = (await ref.get()).data();
        await ref.set({ ...parsed.data, uses: typeof old?.uses === "number" ? old.uses : 0, reserved: typeof old?.reserved === "number" ? old.reserved : 0, updatedAt: new Date().toISOString() });
        return { ok: true };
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
            categories: channels.filter(channel => channel?.type === ChannelType.GuildCategory && channel.permissionsFor(botMember)?.has("ManageChannels")).map(channel => ({ id: channel!.id, name: channel!.name })),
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
