import { createContainer, createMediaGallery, Separator } from "@magicyan/discord";
import { ActionRowBuilder, StringSelectMenuBuilder } from "discord.js";
import type { ProductConfig } from "./commerce.js";

export function productMessage(id: string, product: ProductConfig) {
    const menu = new StringSelectMenuBuilder()
        .setCustomId(`shop/select/${id}`)
        .setPlaceholder("Escolha uma opção")
        .addOptions(product.offers.map(offer => ({ label: offer.label, value: offer.id, description: `${offer.durationDays} dia(s) · R$ ${(offer.priceCents / 100).toFixed(2).replace(".", ",")}` })));
    return {
        flags: "IsComponentsV2" as const,
        components: [createContainer(Number.parseInt(product.color.slice(1), 16),
            `## ${product.title}\n${product.description}`,
            ...(product.imageUrl ? [createMediaGallery(product.imageUrl)] : []),
            ...(product.footer ? [Separator.Default, product.footer] : []),
            new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu),
        )],
        allowedMentions: { parse: [] as [] },
    };
}
