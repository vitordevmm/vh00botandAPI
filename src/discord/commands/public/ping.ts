import { createCommand } from "#base";
import { createComponents, createDate, createRow } from "@magicyan/discord";
import { ApplicationCommandType, ButtonBuilder, ButtonStyle } from "discord.js";

createCommand({
	name: "ping",
	description: "Responde com o tempo de resposta do bot",
	type: ApplicationCommandType.ChatInput,
	async run(interaction){
		const now = createDate();
		const row = createRow(
			// ../../responders/buttons/remind.ts
			new ButtonBuilder({
				customId: `/remind/${now.toISOString()}`,
				style: ButtonStyle.Success,
				label: "Ping",
				emoji: { id: constants.emojis.relogio.match(/\d+/)?.[0] }
			})
		);
		await interaction.reply({
			flags: ["Ephemeral", "IsComponentsV2"],
			components: createComponents(`${constants.emojis.funcionando} Pong`, row),
		});
	}
});
