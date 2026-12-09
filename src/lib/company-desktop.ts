/** The packaged company desktop. It uses company cloud, and does not add a privately hosted server. */
export function companyDesktop(): boolean {
  return typeof window !== "undefined" && window.ogb?.app?.companyDesktop === true;
}
