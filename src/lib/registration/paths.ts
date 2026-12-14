// Where registration lives. The public pages are the league's (/<league>/register/<form>), and
// a person's own sign-up page is linked on the platform's address, where they're signed in (a
// league's own domain doesn't share the sign-in). The office's pages are /office/<league>/registration.

/** The league's list of forms, on the platform's address. */
export const registerPath = (leagueSlug: string) => `/${leagueSlug}/register`;
/** A form, on the platform's address. */
export const formPath = (leagueSlug: string, formSlug: string) => `/${leagueSlug}/register/${formSlug}`;
/** A person's sign-up: where it stands, paying, withdrawing. */
export const signupPath = (leagueSlug: string, formSlug: string, id: number) => `${formPath(leagueSlug, formSlug)}/signup/${id}`;
/** The demo checkout of a sign-up's fee (where no Stripe key is set). */
export const demoPayPath = (leagueSlug: string, formSlug: string, id: number) => `${signupPath(leagueSlug, formSlug, id)}/pay`;

export const officeFormsPath = (leagueSlug: string) => `/office/${leagueSlug}/registration`;
export const officeFormPath = (leagueSlug: string, formId: number) => `${officeFormsPath(leagueSlug)}/${formId}`;
export const officeSignupPath = (leagueSlug: string, formId: number, id: number) => `${officeFormPath(leagueSlug, formId)}/${id}`;
