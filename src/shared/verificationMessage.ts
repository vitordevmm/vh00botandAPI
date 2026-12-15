import { env } from "#env";
import { createContainer, createMediaGallery, Separator } from "@magicyan/discord";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import type { z } from "zod";
import { verificationSettingsSchema } from "./verificationSettings.js";

type Settings = z.infer<typeof verificationSettingsSchema>;

export function verificationMessage(settings: Settings) {
    const button = new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel(settings.buttonLabel)
        .setURL(`${env.PANEL_PUBLIC_URL}/verify`)
        .setEmoji({ id: "1581743920696524952", name: "seguroeverificadoicon" });
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(button);
    const content = [
        `## ${settings.title}\n${settings.description}`,
        settings.imageUrl ? createMediaGallery(settings.imageUrl) : null,
        settings.footer ? Separator.Default : null,
        settings.footer || null,
        row,
    ].filter((item): item is NonNullable<typeof item> => item !== null);
    return {
        flags: "IsComponentsV2" as const,
        components: [createContainer(Number.parseInt(settings.color.slice(1), 16), ...content)],
        allowedMentions: { parse: [] as [] },
    };
}
