import { createContainer, createMediaGallery, Separator } from "@magicyan/discord";
import { ActionRowBuilder, StringSelectMenuBuilder } from "discord.js";
import type { ProductConfig } from "./commerce.js";

export function productMessage(id: string, product: ProductConfig) {
    const menu = new StringSelectMenuBuilder()
        .setCustomId(`shop/select/${id}`)
        .setPlaceholder("Escolha uma opção")
        .addOptions(product.offers.map(offer => ({ label: offer.label, value: offer.id, description: `${offer.durationDays} dia(s) · R$ ${(offer.priceCents / 100).toFixed(2).replace(".", ",")}`, emoji: { id: constants.emojis.produto.match(/\d+/)?.[0] } })));
    return {
        flags: "IsComponentsV2" as const,
        components: [createContainer(Number.parseInt(product.color.slice(1), 16),
            `## ${constants.emojis.produto} ${product.title}\n${product.description}`,
            ...(product.imageUrl ? [createMediaGallery(product.imageUrl)] : []),
            ...(product.footer ? [Separator.Default, product.footer] : []),
            Separator.Default,
            `${constants.emojis.carrinho} Selecione uma opção para adicionar ao carrinho. Você pode adicionar outros produtos depois.`,
            new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu),
        )],
        allowedMentions: { parse: [] as [] },
    };
}
