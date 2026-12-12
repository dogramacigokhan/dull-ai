import { CircleX, Compass, RotateCw } from "lucide-react";
import { isRouteErrorResponse, Link, useRouteError } from "react-router";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { Page } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api";

/** Route error boundary: a render crash or a failed lazy load shows here, inside the shell. */
export function RouteError() {
  const error = useRouteError();
  return (
    <Page narrow>
      <Card>
        <EmptyState
          icon={CircleX}
          tone="red"
          title="This page broke"
          action={
            <Button variant="primary" onClick={() => window.location.reload()}>
              <RotateCw aria-hidden />
              Reload
            </Button>
          }
        >
          {isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : errorMessage(error)}
        </EmptyState>
      </Card>
    </Page>
  );
}

export function NotFoundPage() {
  return (
    <Page narrow>
      <Card>
        <EmptyState
          icon={Compass}
          title="Nothing here"
          action={
            <Button asChild variant="primary">
              <Link to="/">Go to the dashboard</Link>
            </Button>
          }
        >
          This address isn't a page in Dull.
        </EmptyState>
      </Card>
    </Page>
  );
}
