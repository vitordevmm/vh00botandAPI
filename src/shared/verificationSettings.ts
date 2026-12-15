import { z } from "zod";

const snowflake = z.string().regex(/^\d{17,20}$/);
const optionalSnowflake = z.union([snowflake, z.literal("")]);

export const verificationSettingsSchema = z.object({
    channelId: optionalSnowflake,
    verifiedRoleId: optionalSnowflake,
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(1500),
    footer: z.string().trim().max(200),
    imageUrl: z.union([z.url({ protocol: /^https$/ }).max(500), z.literal("")]),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#8fcf78"),
    buttonLabel: z.string().trim().min(1).max(80),
});

export const defaultVerificationSettings = {
    channelId: "",
    verifiedRoleId: "",
    title: "Verificação vh00",
    description: "Confirme sua conta Discord para acessar o servidor.",
    footer: "A verificação abre o site oficial vh00.",
    imageUrl: "",
    color: "#8fcf78",
    buttonLabel: "Verificar conta",
} satisfies z.infer<typeof verificationSettingsSchema>;

export const guildSettingsSchema = z.object({
    entryRoleEnabled: z.boolean(),
    entryRoleId: optionalSnowflake,
    welcomeEnabled: z.boolean().default(false),
    welcomeChannelId: optionalSnowflake.default(""),
    welcomeTitle: z.string().trim().min(1).max(120).default("Bem-vindo ao vh00, {USERMENTION}!"),
    welcomeDescription: z.string().trim().min(1).max(1500).default("Que bom ter você aqui. Confira os canais do servidor para começar."),
    welcomeFooter: z.string().trim().max(200).default(""),
    welcomeImageUrl: z.union([z.url({ protocol: /^https$/ }).max(500), z.literal("")]).default(""),
    welcomeColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#8fcf78"),
});

export const defaultGuildSettings = {
    entryRoleEnabled: false,
    entryRoleId: "",
    welcomeEnabled: false,
    welcomeChannelId: "",
    welcomeTitle: "Bem-vindo ao vh00, {USERMENTION}!",
    welcomeDescription: "Que bom ter você aqui. Confira os canais do servidor para começar.",
    welcomeFooter: "",
    welcomeImageUrl: "",
    welcomeColor: "#8fcf78",
} satisfies z.infer<typeof guildSettingsSchema>;
