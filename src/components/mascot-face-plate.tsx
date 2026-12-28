import type { ReactNode } from "react";
import { PRODUCT_CHEEK, PRODUCT_FACE_PLATE } from "@/lib/mascot-circle";

export function mascotBody(body: string, fit: string, facePlate: boolean): ReactNode {
  return (
    <g transform={fit || undefined}>
      <g dangerouslySetInnerHTML={{ __html: body }} />
      {facePlate ? (
        <>
          <circle cx="100" cy="104" r="62" fill={PRODUCT_FACE_PLATE} />
          <ellipse cx="72" cy="118" rx="11" ry="7" fill={PRODUCT_CHEEK} />
          <ellipse cx="128" cy="118" rx="11" ry="7" fill={PRODUCT_CHEEK} />
        </>
      ) : null}
    </g>
  );
}
