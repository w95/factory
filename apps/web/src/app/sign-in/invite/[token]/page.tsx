import { INVITE_TOKEN, inviteByToken } from "@factory/db";
import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { StandaloneHeading, StandalonePage } from "@/components/standalone-page";
import { Button } from "@/components/ui/button";
import { db } from "../../../../services";
import { signInWithGitHub } from "../../actions";
import { pageTitle } from "@/lib/page-title";


export const dynamic = "force-dynamic";

const NOT_VALID = {
  title: "Invite link not valid",
  body: "This invite link was revoked, replaced by a newer link, or already used. Ask the owner for a new link.",
};

const EXPIRED = { title: "Invite expired", body: "This invite link has expired. Ask the owner for a new link." };

function UnusableInvite({ title, body }: { title: string; body: string }) {
  return (
    <StandalonePage>
      <StandaloneHeading title={title}>{body}</StandaloneHeading>
      <Button variant="outline" size="lg" className="press w-full" render={<Link href="/sign-in" />}>
        Back to sign-in
      </Button>
    </StandalonePage>
  );
}

type Landing = { kind: "unusable"; title: string; body: string } | { kind: "invited"; login: string };

/** Read once per request, so the tab title and the page agree on the invite. */
const landingOf = cache(async (token: string): Promise<Landing> => {
  const invite = INVITE_TOKEN.test(token) ? await inviteByToken(db().db, token) : null;
  if (invite === null) return { kind: "unusable", ...NOT_VALID };
  if (invite.expiresAt <= new Date()) return { kind: "unusable", ...EXPIRED };
  return { kind: "invited", login: invite.login };
});

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const landing = await landingOf((await params).token);
  return pageTitle(landing.kind === "unusable" ? landing.title : "Join");
}

export default async function InviteLanding({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const landing = await landingOf(token);
  if (landing.kind === "unusable") return <UnusableInvite title={landing.title} body={landing.body} />;
  return (
    <StandalonePage>
      <StandaloneHeading title="Join Software Factory">
        You are invited as the GitHub account{" "}
        <strong data-testid="invited-login" className="font-mono font-medium text-foreground">
          {landing.login}
        </strong>
        . Sign in to GitHub as that account to join.
      </StandaloneHeading>
      <form action={signInWithGitHub}>
        <input type="hidden" name="token" value={token} />
        <Button type="submit" size="lg" className="press w-full">
          Sign in with GitHub
        </Button>
      </form>
    </StandalonePage>
  );
}
