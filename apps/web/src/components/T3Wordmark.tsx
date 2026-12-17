import type { SVGProps } from "react";
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <path
        fill="var(--color-octo-mark)"
        d="M2 12a10 10 0 1 1 20 0v7a2 2 0 0 1-4 0v-2h-1v2a2 2 0 0 1-4 0v-2h-2v2a2 2 0 0 1-4 0v-2H6v2a2 2 0 0 1-4 0Z"
      />
      <path
        stroke="var(--color-octo-detail)"
        strokeWidth="2"
        strokeLinecap="round"
        d="M8 9v2m8-2v2m-4 2v.3"
      />
    </svg>
  );
}
