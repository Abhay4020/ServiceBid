const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PG_INT_MAX = 2147483647;
const NUMERIC_12_2_MAX = 9999999999.99;

/**
 * Parse a strict positive 32-bit PostgreSQL integer from number or string.
 * Returns null if invalid.
 */
const parsePositiveInt = (value) => {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 1 && value <= PG_INT_MAX ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= PG_INT_MAX ? parsed : null;
  }
  return null;
};

/**
 * Validate a non-empty string within an optional maximum length.
 */
const isNonEmptyString = (value, maxLength = 255) => {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maxLength;
};

/**
 * Validate an email string format and DB length bound.
 */
const isValidEmail = (value) => {
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 && normalized.length <= 255 && EMAIL_REGEX.test(normalized);
};

/**
 * Validate password policy consistently across registration and admin user management.
 */
const validatePassword = (value) => {
  if (typeof value !== "string") return "Password must be a string.";
  if (value.length < 8) return "Password must be at least 8 characters.";
  if (value.length > 128) return "Password must not exceed 128 characters.";
  return null;
};

/**
 * Parse a finite number within inclusive bounds. Returns null if invalid.
 */
const parseFiniteNumber = (value, { min = -Infinity, max = Infinity } = {}) => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "boolean" || typeof value === "object") return null;
  const num = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return num;
};

/**
 * Escape SQL LIKE/ILIKE wildcard characters (\\, %, _).
 */
const escapeLikePattern = (value) => {
  return String(value).replace(/[\\%_]/g, "\\$&");
};

/**
 * Allow only safe HTTP(S) URLs for external avatar links.
 */
const sanitizeAvatarUrl = (value) => {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString().slice(0, 2048);
    }
  } catch {
    return null;
  }
  return null;
};

module.exports = {
  NUMERIC_12_2_MAX,
  parsePositiveInt,
  isNonEmptyString,
  isValidEmail,
  validatePassword,
  parseFiniteNumber,
  escapeLikePattern,
  sanitizeAvatarUrl,
};
