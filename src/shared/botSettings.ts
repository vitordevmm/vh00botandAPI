import { z } from "zod";

export const botSettingsSchema = z.object({
    presenceText: z.string().trim().min(2).max(100),
    presenceStatus: z.enum(["online", "idle", "dnd"]),
});

export const defaultBotSettings = {
    presenceText: "a comunidade vh00 ✦",
    presenceStatus: "online",
} as const;
