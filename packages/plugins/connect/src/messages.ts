const messages = {
  en: {
    account: 'Account',
    signIn: 'Sign in',
    signOut: 'Sign out',
    signedIn: 'Signed in',
    offline: 'The server cannot be reached. Your progress is kept in this browser and will be sent later.',
    resynced: 'You are back online and your progress is saved.',
    expired: 'Your session expired. Sign in again to keep saving your progress.',
    exhausted: 'You have no attempts left for this quiz.',
    incompatible: 'This site cannot work with its server version. Your progress stays in this browser.',
    logoutFailed: 'Could not sign out. Check your connection and try again.',
  },
  es: {
    account: 'Cuenta',
    signIn: 'Iniciar sesión',
    signOut: 'Cerrar sesión',
    signedIn: 'Sesión iniciada',
    offline: 'No se puede contactar al servidor. Tu avance queda en este navegador y se enviará después.',
    resynced: 'Volviste a estar en línea y tu avance quedó guardado.',
    expired: 'Tu sesión expiró. Inicia sesión de nuevo para seguir guardando tu avance.',
    exhausted: 'No te quedan intentos para este cuestionario.',
    incompatible: 'Este sitio no es compatible con la versión de su servidor. Tu avance queda en este navegador.',
    logoutFailed: 'No se pudo cerrar la sesión. Revisa tu conexión e inténtalo de nuevo.',
  },
};

export type MessageKey = keyof typeof messages.en;

export function translate(language: string | undefined, key: MessageKey): string {
  return (language?.toLowerCase().startsWith('es') ? messages.es : messages.en)[key];
}
