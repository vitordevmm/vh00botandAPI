import { createEvent } from "#base";
import { firestore } from "#database";
import { botSettingsSchema, defaultBotSettings } from "#shared/botSettings.js";
import { ActivityType } from "discord.js";

createEvent({
    name: "vh00 presence",
    event: "clientReady",
    async run(client) {
        firestore.doc("settings/bot").onSnapshot(snapshot => {
            const parsed = botSettingsSchema.safeParse(snapshot.exists ? snapshot.data() : defaultBotSettings);
            if (!parsed.success) return;
            client.user.setPresence({
                status: parsed.data.presenceStatus,
                activities: [{ name: parsed.data.presenceText, type: ActivityType.Watching }],
            });
        }, error => console.error("Falha ao acompanhar a presença do bot:", error.message));
    },
});
