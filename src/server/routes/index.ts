import type { Client } from "discord.js";
import type { FastifyInstance } from "fastify";
import { homeRoute } from "./home.js";
import { adminRoutes } from "./admin.js";
import { publicVerificationRoutes } from "./publicVerification.js";
import { licenseRoutes } from "./licenses.js";
import { zpayWebhookRoutes } from "./zpayWebhook.js";

export function registerRoutes(app: FastifyInstance, client: Client<true>) {
    homeRoute(app, client);
    app.get("/robots.txt", (_, reply) => reply.type("text/plain").send("User-agent: *\nDisallow: /\n"));
    adminRoutes(app, client);
    publicVerificationRoutes(app);
    licenseRoutes(app, client);
    zpayWebhookRoutes(app, client);
}
