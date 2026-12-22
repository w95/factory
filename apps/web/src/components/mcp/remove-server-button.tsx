"use client";

import { AlertDialog, AlertDialogClose, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogPopup, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { removeServer } from "../../app/(dashboard)/settings/mcp/actions";

export function RemoveServerButton({ server }: { server: string }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button variant="destructive-outline" size="sm" aria-label={`Remove ${server}`} />}>Remove</AlertDialogTrigger>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {server}?</AlertDialogTitle>
          <AlertDialogDescription>Its stored credential is deleted. A running turn loses its tools at once.</AlertDialogDescription>
        </AlertDialogHeader>
        <form action={removeServer}>
          <input type="hidden" name="server" value={server} />
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" />}>Keep it</AlertDialogClose>
            <Button type="submit" variant="destructive">
              Remove
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
