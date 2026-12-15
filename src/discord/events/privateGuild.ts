import { createEvent } from "#base";
import { env } from "#env";

createEvent({
    name: "Leave other servers on startup",
    event: "clientReady",
    async run(client) {
        for (const guild of client.guilds.cache.values()) {
            if (guild.id !== env.GUILD_ID) {
                await guild.leave();
            }
        }
    },
});

createEvent({
    name: "Reject other servers",
    event: "guildCreate",
    async run(guild) {
        if (guild.id !== env.GUILD_ID) {
            await guild.leave();
        }
    },
});
