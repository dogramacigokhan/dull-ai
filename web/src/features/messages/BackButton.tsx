import { ChevronLeft } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { Button } from "@/components/ui/button";

/** Phones: back to the page before (or the list); from 1024px the list is beside the chat. */
export function BackButton() {
  const navigate = useNavigate();
  return (
    <Button asChild size="icon" className="lg:hidden">
      <Link
        to="/messages"
        aria-label="Back"
        onClick={(event) => {
          // the router's history index survives a replace (the /tasks/:id redirect), location.key doesn't
          if ((window.history.state as { idx?: number } | null)?.idx) {
            event.preventDefault();
            void navigate(-1);
          }
        }}
      >
        <ChevronLeft aria-hidden />
      </Link>
    </Button>
  );
}
