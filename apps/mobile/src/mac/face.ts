/** The animal of a mate on the Mac: an older one has a colour behind it ("penguin:blue"). */
export const faceOf = ({ face }: { face: string }): string => face.split(":")[0];
