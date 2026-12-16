import { createEvent } from "#base";
import { env } from "#env";
import cookie from "@fastify/cookie";
import formbody from "@fastify/formbody";
import rateLimit from "@fastify/rate-limit";
import secureSession from "@fastify/secure-session";
import staticFiles from "@fastify/static";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ck from "chalk";
import fastify from "fastify";
import { registerRoutes } from "./routes/index.js";

const app = fastify();
app.addContentTypeParser("application/octet-stream", (_request, payload, done) => done(null, payload));
app.register(cookie);
app.register(formbody);
app.register(rateLimit, { global: false });
app.register(secureSession, {
    key: Buffer.from(env.PANEL_SESSION_KEY, "hex"),
    cookieName: "vh00_panel",
    expiry: 60 * 60 * 8,
    cookie: {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: env.PANEL_PUBLIC_URL.startsWith("https://"),
    },
});
const panelDist = fileURLToPath(new URL("../../../panel/dist/", import.meta.url));
if (existsSync(panelDist)) {
    app.register(staticFiles, { root: panelDist, prefix: "/panel/", decorateReply: false });
}

createEvent({
    name: "Start Fastify Server",
    event: "clientReady", once: true,
    async run(client) {
        registerRoutes(app, client);

        const port = process.env.PORT ? Number(process.env.PORT) : env.SERVER_PORT ?? 3000;
        const host = process.env.PORT ? "0.0.0.0" : env.SERVER_HOST ?? "127.0.0.1";

        await app.listen({ port, host })
        .then(() => {
            console.log(ck.green(
                `● ${ck.underline("Fastify")} server listening on port ${port}`
            ));
        })
        .catch(err => {
            console.error(err);
            process.exit(1);
        });
    },
});
