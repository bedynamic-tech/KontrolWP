"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
    />
  )
}

/** A phone or tablet: focusing a text box on open would raise the on-screen keyboard over the dialog. */
function isTouchScreen() {
  return typeof window !== "undefined" && window.matchMedia("(pointer: coarse), (max-width: 639px)").matches
}

/*
 * A dialog traps focus inside itself. PanelUI's dropdowns open their lists in a
 * portal, which by default sits at the end of the page, outside the dialog: the
 * trap pulled focus back the moment a list opened, and the list closed again,
 * so no dropdown in a dialog could be used. Inside a dialog, the dropdowns put
 * their lists in the dialog instead, from this context.
 */
const DialogPortalContainer = React.createContext<HTMLElement | null>(null)

/** The open dialog a dropdown sits in, for its list to open inside; null outside a dialog. */
function useDialogPortalContainer() {
  return React.useContext(DialogPortalContainer)
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  fullScreenOnMobile = false,
  onOpenAutoFocus,
  onEscapeKeyDown,
  ref,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  /** Fill the screen below the sm breakpoint, scrolling as one page. */
  fullScreenOnMobile?: boolean
}) {
  const [container, setContainer] = React.useState<HTMLDivElement | null>(null)
  const setRefs = React.useCallback(
    (node: HTMLDivElement | null) => {
      setContainer(node)
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        ref={setRefs}
        onEscapeKeyDown={(event) => {
          onEscapeKeyDown?.(event)
          // Escape in an open dropdown list closes the list, not the dialog.
          if (container?.querySelector("[data-base-ui-portal] [data-open]")) event.preventDefault()
        }}
        onOpenAutoFocus={(event) => {
          onOpenAutoFocus?.(event)
          // On a touch screen, focus the dialog itself so screen readers still land in it, but no text box.
          if (!event.defaultPrevented && isTouchScreen()) {
            event.preventDefault()
            event.currentTarget instanceof HTMLElement && event.currentTarget.focus({ preventScroll: true })
          }
        }}
        // Centered with margins, not a translate: a transform would offset the
        // dropdown lists that open inside the dialog.
        className={cn(
          "fixed inset-0 z-50 m-auto grid h-fit max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] overflow-y-auto gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
          fullScreenOnMobile &&
            "max-sm:m-0 max-sm:flex max-sm:flex-col max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:overflow-y-auto max-sm:rounded-none max-sm:ring-0 max-sm:pt-[max(1rem,var(--app-inset-top))] max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]"
        )}
        {...props}
      >
        <DialogPortalContainer.Provider value={container}>
          {children}
        </DialogPortalContainer.Provider>
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button
              variant="ghost"
              className={cn(
                "absolute top-2 right-2",
                fullScreenOnMobile && "max-sm:top-[max(0.5rem,var(--app-inset-top))]"
              )}
              size="icon-sm"
            >
              <XIcon
              />
              <span className="sr-only">Close</span>
            </Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "sticky bottom-[-1rem] z-10 -mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t max-sm:mt-auto max-sm:rounded-none bg-[color-mix(in_oklab,var(--muted)_50%,var(--popover))] p-4 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-none font-medium",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  useDialogPortalContainer,
}
