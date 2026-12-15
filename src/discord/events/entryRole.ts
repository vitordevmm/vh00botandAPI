import { createEvent } from "#base";
import { env } from "#env";
import { firestore } from "#database";
import { defaultGuildSettings, guildSettingsSchema } from "#shared/verificationSettings.js";
import { welcomeMessage } from "#shared/welcomeMessage.js";
import { ChannelType } from "discord.js";

createEvent({
    name: "Entry role for new members",
    event: "guildMemberAdd",
    async run(member) {
        if (member.guild.id !== env.GUILD_ID || member.user.bot) return;
        try {
            const snapshot = await firestore.doc("settings/guild").get();
            const settings = guildSettingsSchema.safeParse(snapshot.exists ? snapshot.data() : defaultGuildSettings);
            if (!settings.success) {
                console.error("Configuração do cargo de entrada inválida no Firestore");
                return;
            }
            if (settings.data.entryRoleEnabled && settings.data.entryRoleId) {
                try {
                    await member.guild.members.fetchMe();
                    const role = await member.guild.roles.fetch(settings.data.entryRoleId).catch(() => null);
                    if (!role?.editable) throw new Error("Cargo de entrada indisponível: confira permissões e posição do cargo do bot");
                    await member.roles.add(role, "Cargo de entrada configurado no painel vh00");
                    console.log("Cargo de entrada concedido a um novo membro");
                } catch (error) {
                    console.error("Falha ao conceder cargo de entrada:", error);
                }
            }
            if (settings.data.welcomeEnabled && settings.data.welcomeChannelId) {
                try {
                    const channel = await member.guild.channels.fetch(settings.data.welcomeChannelId);
                    if (!channel || channel.type !== ChannelType.GuildText) throw new Error("Canal de boas-vindas indisponível");
                    await channel.send(welcomeMessage(settings.data, member.id));
                    console.log("Mensagem de boas-vindas enviada a um novo membro");
                } catch (error) {
                    console.error("Falha ao enviar boas-vindas:", error);
                }
            }
        } catch (error) {
            console.error("Falha ao carregar configuração de entrada:", error);
        }
    },
});
