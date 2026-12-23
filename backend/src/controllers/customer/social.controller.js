import { OAuth2Client } from 'google-auth-library';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { query } from '../../config/db.js';
import {
  syncCustomerToAdmin,
  syncRiderToAdmin,
} from '../../helpers/adminSync.js';

const googleClient = new OAuth2Client();

const generateToken = (userId, email, role) =>
  jwt.sign({ user_id: userId, email, role }, process.env.JWT_SECRET, { expiresIn: '24h' });

const normalizeRole = (role) => {
  if (role == null || role === '') return null;
  const normalized = String(role).trim().toLowerCase();
  if (normalized === 'customer') return 'customer';
  if (['rider', 'driver', 'delivery rider'].includes(normalized)) return 'rider';
  return undefined;
};

const findOrCreateSocialUser = async (name, email, avatar, requestedRole, phone) => {
  // Check if user exists by email
  let { rows } = await query('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', [email]);

  if (rows.length) {
    const existingUser = rows[0];
    if (requestedRole && existingUser.role !== requestedRole) return null;
    if (existingUser.role === 'rider' && !existingUser.phone && !phone) {
      const error = new Error('Phone number is required to complete this driver account');
      error.statusCode = 400;
      throw error;
    }

    // Update avatar if empty
    if ((!existingUser.avatar && avatar) || (!existingUser.phone && phone)) {
      const { rows: updated } = await query(
        `UPDATE users SET avatar = COALESCE(avatar, $1), phone = COALESCE(phone, $2)
         WHERE id = $3 RETURNING *`,
        [avatar || null, phone || null, existingUser.id]
      );
      rows[0] = updated[0];
    }

    if (rows[0].role === 'rider') await syncRiderToAdmin(rows[0]);
    else await syncCustomerToAdmin(rows[0]);
    return rows[0];
  }

  // Check emails across other tables
  const [existingRider, existingAdmin] = await Promise.all([
    query('SELECT id FROM riders WHERE LOWER(email) = LOWER($1)', [email]),
    query('SELECT id FROM admins WHERE LOWER(email) = LOWER($1)', [email]),
  ]);
  if (existingRider.rows.length || existingAdmin.rows.length) return null;

  const role = requestedRole || 'customer';
  if (role === 'rider' && !phone) {
    const error = new Error('Phone number is required to create a driver account');
    error.statusCode = 400;
    throw error;
  }

  // Social-only accounts receive an unpredictable password hash. Provider IDs
  // are public identifiers and must not be usable as account passwords.
  const hash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
  const { rows: newUser } = await query(
    'INSERT INTO users (name, email, phone, password_hash, role, avatar) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
    [name, email, phone || null, hash, role, avatar || null]
  );

  if (role === 'rider') {
    await syncRiderToAdmin(newUser[0]);
  } else {
    await syncCustomerToAdmin(newUser[0]);
  }

  return newUser[0];
};

const getRequestedRole = (req, res) => {
  const role = normalizeRole(req.body.role);
  if (role === undefined) {
    res.status(400).json({ success: false, message: 'Role must be customer or rider' });
    return undefined;
  }
  return role;
};

export const googleLogin = async (req, res, next) => {
  try {
    const id_token = req.body.id_token || req.body.idToken || req.body.token;
    if (!id_token)
      return res.status(400).json({ success: false, message: 'Google ID token is required' });

    const requestedRole = getRequestedRole(req, res);
    if (requestedRole === undefined) return;

    const googleClientId = process.env.GOOGLE_CLIENT_ID;
    if (!googleClientId)
      return res.status(503).json({ success: false, message: 'Google sign-in is not configured' });

    const ticket = await googleClient.verifyIdToken({
      idToken: id_token,
      audience: googleClientId,
    });

    const payload = ticket.getPayload();
    if (!payload?.email || payload.email_verified !== true)
      return res.status(401).json({ success: false, message: 'Google account must have a verified email' });

    const { name, email, picture } = payload;

    const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';
    const user = await findOrCreateSocialUser(
      name || email,
      email.toLowerCase().trim(),
      picture,
      requestedRole,
      phone
    );
    if (!user)
      return res.status(409).json({ success: false, message: 'Email already registered with another login method' });

    const token = generateToken(user.id, user.email, user.role);
    const { password_hash, ...safe } = user;

    res.json({ success: true, data: { user: safe, token } });
  } catch (err) {
    if (err.message?.includes('Token used too late') || err.message?.includes('Invalid token') || err.message?.includes('Invalid audience'))
      return res.status(401).json({ success: false, message: 'Invalid Google token: ' + err.message });
    next(err);
  }
};

export const facebookLogin = async (req, res, next) => {
  try {
    const access_token = req.body.access_token || req.body.accessToken || req.body.token;
    if (!access_token)
      return res.status(400).json({ success: false, message: 'Facebook access token is required' });

    const requestedRole = getRequestedRole(req, res);
    if (requestedRole === undefined) return;

    const appId = process.env.META_APP_ID;
    const appSecret = process.env.META_APP_SECRET;
    if (!appId || !appSecret)
      return res.status(503).json({ success: false, message: 'Facebook sign-in is not configured' });

    // Confirm that this token is valid and was issued to the GO4 Meta app.
    const debugUrl = new URL('https://graph.facebook.com/debug_token');
    debugUrl.searchParams.set('input_token', access_token);
    debugUrl.searchParams.set('access_token', `${appId}|${appSecret}`);
    const debugResponse = await fetch(debugUrl);
    const debugResult = await debugResponse.json();
    if (!debugResponse.ok || !debugResult.data?.is_valid || debugResult.data.app_id !== appId)
      return res.status(401).json({ success: false, message: 'Invalid Facebook access token' });

    // Verify token and get user info from Facebook Graph API
    const response = await fetch(
      `https://graph.facebook.com/me?fields=id,name,email,picture.type(large)&access_token=${encodeURIComponent(access_token)}`
    );
    const data = await response.json();

    if (data.error)
      return res.status(401).json({ success: false, message: data.error.message || 'Invalid Facebook token' });

    const { name, email, picture, id: facebookId } = data;
    if (!email || !facebookId)
      return res.status(400).json({ success: false, message: 'Facebook must provide a user ID and email. Please use another login method.' });

    const avatar = picture?.data?.url || null;

    const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';
    const user = await findOrCreateSocialUser(
      name || email,
      email.toLowerCase().trim(),
      avatar,
      requestedRole,
      phone
    );
    if (!user)
      return res.status(409).json({ success: false, message: 'Email already registered with another login method' });

    const token = generateToken(user.id, user.email, user.role);
    const { password_hash, ...safe } = user;

    res.json({ success: true, data: { user: safe, token } });
  } catch (err) { next(err); }
};
