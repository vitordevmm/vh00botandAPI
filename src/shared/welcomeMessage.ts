import { createContainer, createMediaGallery, Separator } from "@magicyan/discord";
import type { z } from "zod";
import { guildSettingsSchema } from "./verificationSettings.js";

type GuildSettings = z.infer<typeof guildSettingsSchema>;

export function renderWelcomeText(value: string, userId: string) {
    return value
        .replaceAll("{USERMENTION}", `<@${userId}>`)
        .replaceAll("{CUPOMWELCOME}", "Cupom indisponível");
}

export function welcomeMessage(settings: GuildSettings, userId: string) {
    const title = renderWelcomeText(settings.welcomeTitle, userId);
    const description = renderWelcomeText(settings.welcomeDescription, userId);
    const footer = renderWelcomeText(settings.welcomeFooter, userId);
    const content = [
        `## ${title}\n${description}`,
        settings.welcomeImageUrl ? createMediaGallery(settings.welcomeImageUrl) : null,
        footer ? Separator.Default : null,
        footer || null,
    ].filter((item): item is NonNullable<typeof item> => item !== null);
    return {
        flags: "IsComponentsV2" as const,
        components: [createContainer(Number.parseInt(settings.welcomeColor.slice(1), 16), ...content)],
        allowedMentions: { parse: [] as [], users: [userId], roles: [] as [] },
    };
}
