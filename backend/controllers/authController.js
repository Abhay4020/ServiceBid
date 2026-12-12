const { pool } = require("../config/db");
const bcrypt = require("bcryptjs");
const { signToken } = require("../config/jwt");
const {
  parsePositiveInt,
  isNonEmptyString,
  isValidEmail,
  validatePassword,
  sanitizeAvatarUrl,
} = require("../utils/validators");

// ─── Optional env-driven initial admin bootstrap (no hardcoded defaults) ───────
const seedAdmin = async () => {
  try {
    const { rows } = await pool.query("SELECT COUNT(*) FROM users WHERE role = 'admin'");
    if (parseInt(rows[0].count, 10) > 0) return;

    const adminEmail = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
    const adminPassword = process.env.SEED_ADMIN_PASSWORD;
    const adminName = process.env.SEED_ADMIN_NAME?.trim() || "Platform Admin";

    if (!adminEmail || !adminPassword) {
      console.warn(
        "⚠️  No admin user exists. Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (min 8 chars) to bootstrap an admin."
      );
      return;
    }

    if (!isValidEmail(adminEmail)) {
      console.warn("⚠️  SEED_ADMIN_EMAIL is invalid; skipping admin bootstrap.");
      return;
    }
    const pwErr = validatePassword(adminPassword);
    if (pwErr) {
      console.warn(`⚠️  SEED_ADMIN_PASSWORD rejected (${pwErr}); skipping admin bootstrap.`);
      return;
    }

    const hashed = await bcrypt.hash(adminPassword, 10);
    await pool.query(
      `INSERT INTO users (name, email, password, role, auth_provider)
       VALUES ($1, $2, $3, 'admin', 'local')
       ON CONFLICT (email) DO NOTHING`,
      [adminName.slice(0, 100), adminEmail, hashed]
    );
    console.log(`✅ Initial admin bootstrapped for ${adminEmail}`);
  } catch (err) {
    console.error("Admin bootstrap check error:", err.message);
  }
};
seedAdmin();

// ─── POST /api/auth/register ─────────────────────────────────────────────────
const register = async (req, res) => {
  const { name, email, password } = req.body;
  if (!isNonEmptyString(name, 100) || !isValidEmail(email) || typeof password !== "string") {
    return res.status(400).json({
      success: false,
      message: "Valid name (1-100 chars), valid email, and password are required.",
    });
  }

  const pwError = validatePassword(password);
  if (pwError) {
    return res.status(400).json({ success: false, message: pwError });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const cleanName = name.trim();

  try {
    const existing = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [normalizedEmail]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ success: false, message: "Email already in use." });
    }

    const hashed = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (name, email, password, role, auth_provider)
       VALUES ($1, $2, $3, 'user', 'local')
       RETURNING id, name, email, role, created_at`,
      [cleanName, normalizedEmail, hashed]
    );

    const user = rows[0];
    const token = signToken(user);
    res.status(201).json({
      success: true,
      token,
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
    });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ success: false, message: "Email already in use." });
    }
    console.error("Register error:", err.message);
    res.status(500).json({ success: false, message: "Registration failed." });
  }
};

// ─── POST /api/auth/login ────────────────────────────────────────────────────
const login = async (req, res) => {
  const { email, password } = req.body;
  if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
    return res.status(400).json({ success: false, message: "Email and password required." });
  }

  try {
    const { rows } = await pool.query(
      "SELECT * FROM users WHERE LOWER(email) = $1 AND is_active = TRUE",
      [email.trim().toLowerCase()]
    );
    const user = rows[0];
    if (!user) {
      return res.status(401).json({ success: false, message: "Invalid email or password." });
    }

    if (!user.password) {
      return res.status(400).json({
        success: false,
        message: "This account uses Google sign-in. Please sign in with Google.",
      });
    }

    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      return res.status(401).json({ success: false, message: "Invalid email or password." });
    }

    const token = signToken(user);
    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        avatar_url: user.avatar_url,
      },
    });
  } catch (err) {
    console.error("Login error:", err.message);
    res.status(500).json({ success: false, message: "Server error during login." });
  }
};

// ─── GET /api/auth/me ────────────────────────────────────────────────────────
const getMe = async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT id, name, email, role, is_active, avatar_url, auth_provider, created_at FROM users WHERE id = $1",
      [req.user.id]
    );
    if (!rows[0]) return res.status(404).json({ success: false, message: "User not found." });
    res.json({ success: true, user: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ─── Google OAuth callback ────────────────────────────────────────────────────
// Called after passport.authenticate("google") succeeds.
// Verifies Google email verification, active status, and safely upserts user.
const googleCallback = async (googleProfile) => {
  const googleId = googleProfile.id;
  const emailEntry = googleProfile.emails?.[0];
  const rawEmail = emailEntry?.value || googleProfile._json?.email || null;
  const emailVerified =
    googleProfile._json?.email_verified === true || emailEntry?.verified === true;
  const name = isNonEmptyString(googleProfile.displayName, 100)
    ? googleProfile.displayName.trim()
    : "Google User";
  const avatarUrl = sanitizeAvatarUrl(googleProfile.photos?.[0]?.value);

  if (!rawEmail || !emailVerified) {
    const err = new Error("Google account email is missing or unverified.");
    err.code = "google_unverified";
    throw err;
  }

  const email = rawEmail.trim().toLowerCase();

  let { rows } = await pool.query("SELECT * FROM users WHERE google_id = $1", [googleId]);

  if (rows.length === 0) {
    ({ rows } = await pool.query("SELECT * FROM users WHERE LOWER(email) = $1", [email]));
    if (rows.length > 0) {
      const existingUser = rows[0];

      if (!existingUser.is_active) {
        const err = new Error("This account has been deactivated.");
        err.code = "account_disabled";
        throw err;
      }

      // Prevent silent OAuth takeover of privileged admin accounts
      if (existingUser.role === "admin") {
        const err = new Error("Admin accounts cannot be auto-linked via Google sign-in.");
        err.code = "admin_link_blocked";
        throw err;
      }

      await pool.query(
        `UPDATE users
         SET google_id = $1,
             avatar_url = COALESCE($2, avatar_url),
             updated_at = NOW()
         WHERE id = $3`,
        [googleId, avatarUrl, existingUser.id]
      );
      rows[0].google_id = googleId;
      if (avatarUrl) rows[0].avatar_url = avatarUrl;
    } else {
      ({ rows } = await pool.query(
        `INSERT INTO users (name, email, google_id, avatar_url, role, auth_provider)
         VALUES ($1, $2, $3, $4, 'user', 'google')
         RETURNING *`,
        [name, email, googleId, avatarUrl]
      ));
    }
  } else {
    if (!rows[0].is_active) {
      const err = new Error("This account has been deactivated.");
      err.code = "account_disabled";
      throw err;
    }
    if (avatarUrl && rows[0].avatar_url !== avatarUrl) {
      await pool.query("UPDATE users SET avatar_url = $1, updated_at = NOW() WHERE id = $2", [
        avatarUrl,
        rows[0].id,
      ]);
      rows[0].avatar_url = avatarUrl;
    }
  }

  const user = rows[0];
  const token = signToken(user);
  return {
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      avatar_url: user.avatar_url,
    },
  };
};

// ─── GET /api/users (admin only) ─────────────────────────────────────────────
const getAllUsers = async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT id, name, email, role, is_active, auth_provider, avatar_url, created_at FROM users ORDER BY created_at DESC"
    );
    res.json({ success: true, users: rows });
  } catch (err) {
    res.status(500).json({ success: false, message: "Failed to fetch users." });
  }
};

// ─── POST /api/users (admin creates user) ────────────────────────────────────
const createUser = async (req, res) => {
  const { name, email, password, role } = req.body;
  if (!isNonEmptyString(name, 100) || !isValidEmail(email) || typeof password !== "string" || !role) {
    return res.status(400).json({ success: false, message: "Valid name, email, password, and role are required." });
  }
  if (!["admin", "user"].includes(role)) {
    return res.status(400).json({ success: false, message: "Role must be 'admin' or 'user'." });
  }

  const pwError = validatePassword(password);
  if (pwError) {
    return res.status(400).json({ success: false, message: pwError });
  }

  const normalizedEmail = email.trim().toLowerCase();

  try {
    const existing = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [normalizedEmail]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ success: false, message: "Email already in use." });
    }

    const hashed = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (name, email, password, role, auth_provider)
       VALUES ($1, $2, $3, $4, 'local')
       RETURNING id, name, email, role, is_active, created_at`,
      [name.trim(), normalizedEmail, hashed, role]
    );
    res.status(201).json({ success: true, user: rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ success: false, message: "Email already in use." });
    }
    console.error("Create user error:", err.message);
    res.status(500).json({ success: false, message: "Failed to create user." });
  }
};

// ─── PUT /api/users/:id (admin only) ─────────────────────────────────────────
const updateUser = async (req, res) => {
  const userId = parsePositiveInt(req.params.id);
  if (!userId) {
    return res.status(400).json({ success: false, message: "Invalid user ID." });
  }

  const { name, email, password, role, is_active } = req.body;

  try {
    const fields = [];
    const values = [];
    let idx = 1;

    if (name !== undefined) {
      if (!isNonEmptyString(name, 100)) {
        return res.status(400).json({ success: false, message: "Name must be 1-100 characters." });
      }
      fields.push(`name = $${idx++}`);
      values.push(name.trim());
    }
    if (email !== undefined) {
      if (!isValidEmail(email)) {
        return res.status(400).json({ success: false, message: "Invalid email address." });
      }
      fields.push(`email = $${idx++}`);
      values.push(email.trim().toLowerCase());
    }
    if (role !== undefined) {
      if (!["admin", "user"].includes(role)) {
        return res.status(400).json({ success: false, message: "Role must be 'admin' or 'user'." });
      }
      fields.push(`role = $${idx++}`);
      values.push(role);
    }
    if (is_active !== undefined) {
      if (typeof is_active !== "boolean") {
        return res.status(400).json({ success: false, message: "is_active must be a boolean." });
      }
      fields.push(`is_active = $${idx++}`);
      values.push(is_active);
    }
    if (password !== undefined && password !== "") {
      const pwError = validatePassword(password);
      if (pwError) {
        return res.status(400).json({ success: false, message: pwError });
      }
      const hashed = await bcrypt.hash(password, 10);
      fields.push(`password = $${idx++}`);
      values.push(hashed);
    }

    if (fields.length === 0) {
      return res.status(400).json({ success: false, message: "Nothing to update." });
    }

    fields.push(`updated_at = NOW()`);
    values.push(userId);

    const { rows } = await pool.query(
      `UPDATE users SET ${fields.join(", ")} WHERE id = $${idx}
       RETURNING id, name, email, role, is_active, created_at`,
      values
    );
    if (!rows[0]) return res.status(404).json({ success: false, message: "User not found." });
    res.json({ success: true, user: rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ success: false, message: "Email already in use." });
    }
    console.error("Update user error:", err.message);
    res.status(500).json({ success: false, message: "Failed to update user." });
  }
};

// ─── DELETE /api/users/:id (admin only) ──────────────────────────────────────
const deleteUser = async (req, res) => {
  const userId = parsePositiveInt(req.params.id);
  if (!userId) {
    return res.status(400).json({ success: false, message: "Invalid user ID." });
  }
  if (userId === req.user.id) {
    return res.status(400).json({ success: false, message: "You cannot delete your own account." });
  }

  try {
    const { rowCount } = await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    if (rowCount === 0) return res.status(404).json({ success: false, message: "User not found." });
    res.json({ success: true, message: "User deleted." });
  } catch (err) {
    res.status(500).json({ success: false, message: "Failed to delete user." });
  }
};

module.exports = { login, register, getMe, getAllUsers, createUser, updateUser, deleteUser, googleCallback };
