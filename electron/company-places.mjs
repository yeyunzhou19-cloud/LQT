/** The packaged company desktop does not add a privately hosted server. An unpackaged dev build still can. A remote client never adds one. */
export function ownServerAddAllowed({ packaged, remoteClient }) {
  return packaged !== true && remoteClient !== true;
}
