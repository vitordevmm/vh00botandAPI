import constantsJson from "../constants.json" with { type: "json" };
import emojisJson from "../emojis.json" with { type: "json" };

const projectConstants = Object.freeze({ ...constantsJson, emojis: emojisJson });

declare global {
    const constants: typeof projectConstants;
}
Object.assign(globalThis, Object.freeze({
    constants: projectConstants
}));
