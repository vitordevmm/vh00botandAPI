import { createEvent } from "#base";
import { env } from "#env";
import { firestore } from "#database";
import { defaultGuildSettings, guildSettingsSchema } from "#shared/verificationSettings.js";

createEvent({
    name: "Entry role for new members",
    event: "guildMemberAdd",
    async run(member) {
        if (member.guild.id !== env.GUILD_ID || member.user.bot) return;
        const snapshot = await firestore.doc("settings/guild").get();
        const settings = guildSettingsSchema.safeParse(snapshot.exists ? snapshot.data() : defaultGuildSettings);
        if (!settings.success || !settings.data.entryRoleEnabled || !settings.data.entryRoleId) return;
        const role = await member.guild.roles.fetch(settings.data.entryRoleId).catch(() => null);
        if (!role?.editable) return;
        await member.roles.add(role, "Cargo de entrada configurado no painel vh00")
            .catch(error => console.error("Falha ao conceder cargo de entrada:", error));
    },
});
