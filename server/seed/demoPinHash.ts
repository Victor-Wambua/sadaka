/**
 * PBKDF2-SHA256 hash (600,000 iterations, random salt) of the demo PIN, which is public: the sign-in page
 * prints it. It is precomputed so that opening the demo does not spend a few hundred milliseconds of
 * CPU deriving it on a phone. tests/seed.test.ts checks that it still matches `DEMO_PIN`.
 */
export const DEMO_PIN_HASH =
  'pbkdf2-sha256$600000$fb0eb63464acafb3b27bb5094477bbd9$440308b516bdfbbf4c289ce255a351f700175b274b5c43afeb3e82b86becb358';
