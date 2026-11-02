// The Aura-2 English voices the tutor can speak with (Deepgram's own descriptions).
// The server accepts the same names (app/src/knowledge-check/voices.ts).

/** @typedef {{ gender: "F" | "M", accent: string, traits: string }} Voice */

export const DEFAULT_VOICE = "thalia"

/** @type {Record<string, Voice>} */
export const VOICES = {
    amalthea: { gender: "F", accent: "Filipino", traits: "Engaging, Natural, Cheerful" },
    andromeda: { gender: "F", accent: "American", traits: "Casual, Expressive, Comfortable" },
    apollo: { gender: "M", accent: "American", traits: "Confident, Comfortable, Casual" },
    arcas: { gender: "M", accent: "American", traits: "Natural, Smooth, Clear, Comfortable" },
    aries: { gender: "M", accent: "American", traits: "Warm, Energetic, Caring" },
    asteria: { gender: "F", accent: "American", traits: "Clear, Confident, Knowledgeable, Energetic" },
    athena: { gender: "F", accent: "American", traits: "Calm, Smooth, Professional" },
    atlas: { gender: "M", accent: "American", traits: "Enthusiastic, Confident, Approachable, Friendly" },
    aurora: { gender: "F", accent: "American", traits: "Cheerful, Expressive, Energetic" },
    callista: { gender: "F", accent: "American", traits: "Clear, Energetic, Professional, Smooth" },
    cora: { gender: "F", accent: "American", traits: "Smooth, Melodic, Caring" },
    cordelia: { gender: "F", accent: "American", traits: "Approachable, Warm, Polite" },
    delia: { gender: "F", accent: "American", traits: "Casual, Friendly, Cheerful, Breathy" },
    draco: { gender: "M", accent: "British", traits: "Warm, Approachable, Trustworthy, Baritone" },
    electra: { gender: "F", accent: "American", traits: "Professional, Engaging, Knowledgeable" },
    harmonia: { gender: "F", accent: "American", traits: "Empathetic, Clear, Calm, Confident" },
    helena: { gender: "F", accent: "American", traits: "Caring, Natural, Positive, Friendly, Raspy" },
    hera: { gender: "F", accent: "American", traits: "Smooth, Warm, Professional" },
    hermes: { gender: "M", accent: "American", traits: "Expressive, Engaging, Professional" },
    hyperion: { gender: "M", accent: "Australian", traits: "Caring, Warm, Empathetic" },
    iris: { gender: "F", accent: "American", traits: "Cheerful, Positive, Approachable" },
    janus: { gender: "F", accent: "American", traits: "Southern, Smooth, Trustworthy" },
    juno: { gender: "F", accent: "American", traits: "Natural, Engaging, Melodic, Breathy" },
    jupiter: { gender: "M", accent: "American", traits: "Expressive, Knowledgeable, Baritone" },
    luna: { gender: "F", accent: "American", traits: "Friendly, Natural, Engaging" },
    mars: { gender: "M", accent: "American", traits: "Smooth, Patient, Trustworthy, Baritone" },
    minerva: { gender: "F", accent: "American", traits: "Positive, Friendly, Natural" },
    neptune: { gender: "M", accent: "American", traits: "Professional, Patient, Polite" },
    odysseus: { gender: "M", accent: "American", traits: "Calm, Smooth, Comfortable, Professional" },
    ophelia: { gender: "F", accent: "American", traits: "Expressive, Enthusiastic, Cheerful" },
    orion: { gender: "M", accent: "American", traits: "Approachable, Comfortable, Calm, Polite" },
    orpheus: { gender: "M", accent: "American", traits: "Professional, Clear, Confident, Trustworthy" },
    pandora: { gender: "F", accent: "British", traits: "Smooth, Calm, Melodic, Breathy" },
    phoebe: { gender: "F", accent: "American", traits: "Energetic, Warm, Casual" },
    pluto: { gender: "M", accent: "American", traits: "Smooth, Calm, Empathetic, Baritone" },
    saturn: { gender: "M", accent: "American", traits: "Knowledgeable, Confident, Baritone" },
    thalia: { gender: "F", accent: "American", traits: "Clear, Confident, Energetic, Enthusiastic" },
    theia: { gender: "F", accent: "Australian", traits: "Expressive, Polite, Sincere" },
    vesta: { gender: "F", accent: "American", traits: "Natural, Expressive, Patient, Empathetic" },
    zeus: { gender: "M", accent: "American", traits: "Deep, Trustworthy, Smooth" },
}

/**
 * Menu text for one voice: name, accent and its first two traits.
 * @param {string} name - A key of VOICES.
 */
export function voiceLabel(name) {
    const voice = VOICES[name]
    const shown = name.charAt(0).toUpperCase() + name.slice(1)
    if (!voice) return shown
    return `${shown} · ${voice.accent} · ${voice.traits.split(", ").slice(0, 2).join(", ").toLowerCase()}`
}

/**
 * The full description shown under the menu.
 * @param {string} name - A key of VOICES.
 */
export function voiceDetail(name) {
    const voice = VOICES[name]
    if (!voice) return ""
    return `${voice.gender === "F" ? "Feminine" : "Masculine"} · ${voice.accent} · ${voice.traits}`
}

/**
 * VOICES names grouped for the menu.
 * @returns {{ label: string, names: string[] }[]}
 */
export function voiceGroups() {
    const names = Object.keys(VOICES)
    return [
        { label: "Feminine", names: names.filter((name) => VOICES[name].gender === "F") },
        { label: "Masculine", names: names.filter((name) => VOICES[name].gender === "M") },
    ]
}
