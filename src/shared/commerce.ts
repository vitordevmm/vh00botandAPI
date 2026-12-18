import { z } from "zod";

export const snowflake = z.string().regex(/^\d{17,20}$/);
export const offerSchema = z.object({
    id: z.string().regex(/^[a-z0-9-]{1,32}$/),
    label: z.string().trim().min(1).max(100),
    durationDays: z.number().int().min(1).max(3650),
    priceCents: z.number().int().min(200).max(200000),
});
export const productConfigSchema = z.object({
    name: z.string().trim().min(2).max(80),
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(1500),
    footer: z.string().trim().max(200),
    imageUrl: z.union([z.url({ protocol: /^https$/ }).max(500), z.literal("")]),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    channelId: snowflake.or(z.literal("")),
    cartCategoryId: snowflake.or(z.literal("")),
    clientRoleId: snowflake.or(z.literal("")),
    downloadChannelId: snowflake.or(z.literal("")),
    downloadUrl: z.union([z.url({ protocol: /^https$/ }).max(1000), z.literal("")]),
    tutorialUrl: z.union([z.url({ protocol: /^https$/ }).max(500), z.literal("")]),
    offers: z.array(offerSchema).min(1).max(25).refine(items => new Set(items.map(item => item.id)).size === items.length),
    active: z.boolean(),
});
export type ProductConfig = z.infer<typeof productConfigSchema>;

export const couponSchema = z.object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,24}$/),
    type: z.enum(["percent", "fixed"]),
    value: z.number().int().min(1).max(100000),
    maxUses: z.number().int().min(1).max(100000),
    expiresAt: z.string().datetime().nullable(),
    active: z.boolean(),
}).refine(value => value.type !== "percent" || value.value <= 100);
export type Coupon = z.infer<typeof couponSchema>;
