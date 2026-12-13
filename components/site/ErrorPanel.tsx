"use client";

import Image from "next/image";
import { useEffect, useRef } from "react";
import { Button, LinkButton } from "../ui/Button";
import { errorDigest, reportClientError } from "./reportClientError";

/**
 * What every error.tsx shows: a calm message, a retry, a way out, and a reference that matches
 * the server log. The heading takes focus so screen readers announce what happened.
 */
export function ErrorPanel({ error, retry, homeHref, homeLabel }: { error: unknown; retry: () => void; homeHref: string; homeLabel: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const digest = errorDigest(error);

  useEffect(() => {
    reportClientError(error);
    heading.current?.focus();
  }, [error]);

  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-4 py-12 text-center">
      <Image src="/images/illustrations/offline.png" alt="" width={200} height={200} className="h-44 w-44" />
      <h1 ref={heading} tabIndex={-1} className="mt-4 text-2xl outline-none">
        Something went wrong
      </h1>
      <p className="mt-2 text-stone">We could not show this page just now. Please try again in a moment.</p>
      <div className="mt-5 flex flex-wrap justify-center gap-3">
        <Button type="button" onClick={() => retry()}>
          Try again
        </Button>
        <LinkButton href={homeHref} variant="secondary">
          {homeLabel}
        </LinkButton>
      </div>
      {digest ? <p className="mt-6 text-sm text-stone">If this keeps happening, quote reference {digest}.</p> : null}
    </div>
  );
}
