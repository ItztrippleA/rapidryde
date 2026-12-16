/**
 * Onboarding / KYC gates.
 *
 * - ALLOW_INCOMPLETE_ACCOUNT: sign-in / sign-up open home even if
 *   backend profile / NIN / wallet data is empty or unfinished.
 * - SKIP_NIN_VERIFICATION: hide NIN prompts and mark identity approved locally.
 */
export const ALLOW_INCOMPLETE_ACCOUNT = false;
export const SKIP_NIN_VERIFICATION = false;
