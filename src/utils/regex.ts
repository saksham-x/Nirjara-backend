/**
 * Escapes user input before it is embedded in a MongoDB $regex, so that a
 * search term such as "a.*b" is matched literally instead of being executed
 * as a pattern.
 */
export const escapeRegex = (input: string): string => input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
