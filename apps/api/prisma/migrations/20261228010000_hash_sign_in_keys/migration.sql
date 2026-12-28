-- Sign-in and password reset keys are kept as a SHA-256 fingerprint. Hashing the ones in use keeps everybody signed in.
UPDATE "Session" SET "token" = encode(sha256(convert_to("token", 'UTF8')), 'hex');
UPDATE "PasswordResetToken" SET "token" = encode(sha256(convert_to("token", 'UTF8')), 'hex');
