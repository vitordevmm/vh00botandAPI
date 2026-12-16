import { validateEnv } from "@constatic/base";
import { z } from "zod";
import "./constants.js";

export const env = await validateEnv(z.looseObject({
    BOT_TOKEN: z.string("Discord Bot Token is required").min(1),
    WEBHOOK_LOGS_URL: z.url().optional(),
    GUILD_ID: z.string().regex(/^\d{17,20}$/, "Discord Guild ID is required").min(1),
    SERVER_PORT: z.coerce.number().min(1).optional(),
    SERVER_HOST: z.string().optional(),
    FIREBASE_PROJECT_ID: z.string().min(1),
    GOOGLE_APPLICATION_CREDENTIALS: z.string().min(1).optional(),
    FIREBASE_SERVICE_ACCOUNT_JSON: z.string().min(1).optional(),
    DISCORD_CLIENT_ID: z.string().regex(/^\d{17,20}$/),
    DISCORD_CLIENT_SECRET: z.string().min(1),
    PANEL_OWNER_DISCORD_ID: z.string().regex(/^\d{17,20}$/),
    PANEL_PUBLIC_URL: z.url(),
    PANEL_APP_URL: z.url(),
    PANEL_BACKEND_URL: z.url().optional(),
    PANEL_SESSION_KEY: z.string().regex(/^[a-f0-9]{64}$/),
    IDENTIFIER_HASH_KEY: z.string().regex(/^[a-f0-9]{64}$/),
    FIREBASE_STORAGE_BUCKET: z.string().min(3).optional(),
    ZPAY_CLIENT_ID: z.string().startsWith("zpk_").optional(),
    ZPAY_CLIENT_SECRET: z.string().startsWith("zsk_").optional(),
    ZPAY_WEBHOOK_SECRET: z.string().startsWith("zwhsec_").optional(),
}));
