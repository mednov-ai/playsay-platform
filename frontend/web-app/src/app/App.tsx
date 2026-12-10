import { useEffect, useState } from "react";
import { LegacyMaterialListContext } from "../features/materials/model/legacyMaterialList";
import { AppShell } from "./AppShell";
import { useAppController } from "./useAppController";
import { isStudentInvitePath, lessonAccessRouteFromPath, lessonGuestRouteFromPath, paymentTokenFromPath, registrationRouteFromPath, subscribeToPathnameHistory } from "./routes";
import { PublicPaymentPage } from "../features/payments";
import { RegistrationPage, StudentInvitePage } from "../features/registration";
import { LessonAccessPage, LessonAssertionPage, LessonGuestApp } from "../features/lesson-access";

export function App() {
  const [publicLocation, setPublicLocation] = useState(() => currentPublicLocation());

  useEffect(() => subscribeToPathnameHistory(window, () => {
    setPublicLocation(currentPublicLocation());
  }), []);

  const pathname = new URL(publicLocation, window.location.origin).pathname;
  const publicPaymentToken = paymentTokenFromPath(pathname);
  if (publicPaymentToken) {
    return <PublicPaymentPage publicToken={publicPaymentToken} />;
  }
  const lessonGuestRoute = lessonGuestRouteFromPath(pathname);
  if (lessonGuestRoute) {
    return <LessonGuestApp route={lessonGuestRoute} />;
  }
  const lessonAccessRoute = lessonAccessRouteFromPath(pathname);
  if (lessonAccessRoute) {
    if (lessonAccessRoute.kind === "legacy" && lessonAccessRoute.auth) {
      return <LessonAssertionPage lessonId={lessonAccessRoute.lessonId} />;
    }
    return (
      <LessonAccessPage
        code={lessonAccessRoute.kind === "code" ? lessonAccessRoute.code : undefined}
        lessonId={lessonAccessRoute.kind === "legacy" ? lessonAccessRoute.lessonId : undefined}
      />
    );
  }
  const registrationRoute = registrationRouteFromPath(pathname);
  if (registrationRoute) {
    return <RegistrationPage key={publicLocation} route={registrationRoute} />;
  }
  if (isStudentInvitePath(pathname)) {
    return <StudentInvitePage />;
  }
  return <AuthenticatedApp />;
}

function currentPublicLocation(): string {
  return `${window.location.pathname}${window.location.search}`;
}

function AuthenticatedApp() {
  const controller = useAppController();
  return <LegacyMaterialListContext.Provider value={controller.ensureLegacyMaterialList}>
    <AppShell {...controller} />
  </LegacyMaterialListContext.Provider>;
}
