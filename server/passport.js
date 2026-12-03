const { Strategy: JwtStrategy } = require("passport-jwt");
const { Strategy: LocalStrategy } = require("passport-local");
const passport = require("passport");
const bcrypt = require("bcryptjs");

const query = require("./queries");
const knex = require("./knex");
const env = require("./env");
const sessionStore = require("../acde-backend/session-store");

// Inline pure-JS Passport API-key strategy (replaces legacy passport-localapikey-update,
// whose pkginfo dependency crashes when bundled because module.filename is undefined).
class LocalAPIKeyStrategy {
  constructor(options, verify) {
    this.name = "localapikey";
    this.apiKeyField = options.apiKeyField || "apikey";
    this.apiKeyHeader = (options.apiKeyHeader || "x-api-key").toLowerCase();
    this._verify = verify;
  }

  authenticate(req) {
    const rawKey =
      (req.headers && req.headers[this.apiKeyHeader]) ||
      (req.body && req.body[this.apiKeyField]) ||
      (req.query && req.query[this.apiKeyField]);
    if (typeof rawKey !== "string" || !rawKey.trim()) {
      return this.fail({ message: "Missing API key" }, 400);
    }
    this._verify(rawKey.trim(), (err, user, info) => {
      if (err) return this.error(err);
      if (!user) return this.fail(info);
      return this.success(user, info);
    });
  }
}

const jwtOptions = {
  jwtFromRequest: (req) => {
    if (req.cookies?.token) return req.cookies.token;
    if (
      req.headers?.["x-api-key"] ||
      req.headers?.["x-kutt-no-auto-session"] === "1"
    ) {
      return null;
    }
    return sessionStore.getActiveToken();
  },
  secretOrKey: env.JWT_SECRET
};

passport.use(
  new JwtStrategy(jwtOptions, async (payload, done) => {
    try {
      // 'sub' used to be the email address
      // this check makes sure to invalidate old JWTs where the sub is still the email address
      if (typeof payload.sub === "string" || !payload.sub) {
        return done(null, false);
      }
      const user = await query.user.find({ id: payload.sub });
      if (!user) return done(null, false);
      return done(null, user, payload);
    } catch (err) {
      return done(err);
    }
  })
);

if (!env.DISALLOW_LOGIN_FORM) {
  const localOptions = {
    usernameField: "email"
  };
  
  passport.use(
    new LocalStrategy(localOptions, async (email, password, done) => {
      try {
        const user = await query.user.find({ email });
        if (!user) {
          return done(null, false);
        }
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
          return done(null, false);
        }
        return done(null, user);
      } catch (err) {
        return done(err);
      }
    })
  );
}


const localAPIKeyOptions = {
  apiKeyField: "apikey",
  apiKeyHeader: "x-api-key"
};

passport.use(
  new LocalAPIKeyStrategy(localAPIKeyOptions, async (apikey, done) => {
    try {
      if (typeof apikey !== "string" || !apikey) {
        return done(null, false);
      }
      const user = await knex("users").where("apikey", "=", apikey).first();
      if (!user) {
        return done(null, false);
      }
      return done(null, user);
    } catch (err) {
      return done(err);
    }
  })
);

// OIDC is disabled in the local Dopame OS desktop build.
