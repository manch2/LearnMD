import type { I18nAdapter, TranslatedString, I18nConfig } from '../types';

/**
 * Default translations store
 */
interface TranslationStore {
  [lang: string]: {
    [key: string]: string;
  };
}

/**
 * i18n Manager class
 */
export class I18nManager implements I18nAdapter {
  private _currentLanguage: string;
  private readonly _availableLanguages: string[];
  private readonly _translations: TranslationStore;
  private readonly _config: I18nConfig | null = null;

  constructor(config?: I18nConfig) {
    this._currentLanguage = config?.defaultLanguage || 'en';
    this._availableLanguages = config?.availableLanguages || ['en'];
    this._translations = {};

    if (config?.translations) {
      this._translations = config.translations;
    }

    this._config = config || null;
  }

  get currentLanguage(): string {
    return this._currentLanguage;
  }

  get availableLanguages(): string[] {
    return this._availableLanguages;
  }

  /**
   * Set the current language
   */
  setLanguage(lang: string): void {
    if (this._availableLanguages.includes(lang)) {
      this._currentLanguage = lang;
      this.emitLanguageChange(lang);
    } else {
      console.warn(
        `Language "${lang}" is not available. Available: ${this._availableLanguages.join(', ')}`
      );
    }
  }

  /**
   * Add translations for a language
   */
  addTranslations(lang: string, translations: Record<string, string>): void {
    if (!this._translations[lang]) {
      this._translations[lang] = {};
    }
    this._translations[lang] = { ...this._translations[lang], ...translations };

    if (!this._availableLanguages.includes(lang)) {
      this._availableLanguages.push(lang);
    }
  }

  /**
   * Translate a key to current language
   */
  translate(key: string, lang?: string): string {
    const targetLang = lang || this._currentLanguage;
    const translation = this._translations[targetLang]?.[key];

    if (translation) {
      return translation;
    }

    // Fallback to default language
    const defaultLang = this._config?.defaultLanguage || 'en';
    const fallback = this._translations[defaultLang]?.[key];

    if (fallback) {
      return fallback;
    }

    // Return key if no translation found
    return key;
  }

  /**
   * Translate an object with translatable strings
   */
  translateObject<T extends Record<string, unknown>>(obj: T, lang?: string): T {
    const targetLang = lang || this._currentLanguage;
    const result: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(obj)) {
      if (this.isTranslatedString(value)) {
        result[key] = value[targetLang] || value[Object.keys(value)[0]];
      } else if (typeof value === 'object' && value !== null) {
        result[key] = this.translateObject(value as Record<string, unknown>, lang);
      } else {
        result[key] = value;
      }
    }

    return result as T;
  }

  /**
   * Check if a value is a translated string
   */
  private isTranslatedString(value: unknown): value is TranslatedString {
    if (typeof value !== 'object' || value === null) {
      return false;
    }

    const keys = Object.keys(value);
    return keys.length > 0 && keys.every((k) => k.length === 2); // Language codes are typically 2 chars
  }

  /**
   * Get paragraph-level translation
   * Format: <Paragraph i18n="key"><en>Text</en><es>Texto</es></Paragraph>
   */
  getParagraphTranslation(paragraphContent: string): string {
    const tagContents = `[^<]*(?:<(?!<\\/${this._currentLanguage}>)[^<]*)*`;
    const langRegex = new RegExp(`<${this._currentLanguage}>(${tagContents})<\\/${this._currentLanguage}>`, "g");
    const match = langRegex.exec(paragraphContent);

    if (match) {
      return match[1].trim();
    }

    // Fallback to first available language
    const fallbackRegex = /<(\w{2})>([^<]*(?:<(?!<\/\1>)[^<]*)*)<\/\1>/;
    const fallbackMatch = fallbackRegex.exec(paragraphContent);

    if (fallbackMatch) {
      return fallbackMatch[2].trim();
    }

    return paragraphContent;
  }

  /**
   * Extract all translatable paragraphs from content
   */
  extractTranslatableParagraphs(
    content: string
  ): Array<{ key: string; translations: Record<string, string> }> {
    const paragraphs: Array<{ key: string; translations: Record<string, string> }> = [];
    const paragraphRegex = /<Paragraph\s+i18n=["']([^"']*)["']\s*>([^<]*(?:<(?!<\/Paragraph>)[^<]*)*)<\/Paragraph>/g;
    let match;

    while ((match = paragraphRegex.exec(content)) !== null) {
      const key = match[1];
      const content_ = match[2];
      const translations: Record<string, string> = {};

      const langRegex = /<(\w{2})>([\s\S]*?)<\/\1>/g;
      let langMatch;

      while ((langMatch = langRegex.exec(content_)) !== null) {
        translations[langMatch[1]] = langMatch[2].trim();
      }

      paragraphs.push({ key, translations });
    }

    return paragraphs;
  }

  /**
   * Process content and replace translatable paragraphs
   */
  processContent(content: string): string {
    return content.replace(
      /<Paragraph\s+i18n=["']([^"']*)["']\s*>([^<]*(?:<(?!<\/Paragraph>)[^<]*)*)<\/Paragraph>/g,
      (_match, key, content_) => {
        const translated = this.getParagraphTranslation(content_);
        return `<p data-i18n="${key}">${translated}</p>`;
      }
    );
  }

  /**
   * Event listener for language changes
   */
  private emitLanguageChange(lang: string): void {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('learnmd:languageChange', { detail: { language: lang } })
      );
    }
  }

  /**
   * Subscribe to language changes
   */
  onLanguageChange(callback: (lang: string) => void): () => void {
    const handler = (event: CustomEvent) => {
      callback(event.detail.language);
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('learnmd:languageChange', handler as EventListener);
    }

    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('learnmd:languageChange', handler as EventListener);
      }
    };
  }
}

/**
 * Create i18n instance with configuration
 */
export function createI18n(config?: I18nConfig): I18nManager {
  return new I18nManager(config);
}

/**
 * Common translation keys
 */
export const COMMON_TRANSLATIONS = {
  en: {
    'nav.home': 'Home',
    'nav.courses': 'Courses',
    'nav.progress': 'Progress',
    'nav.settings': 'Settings',
    'course.start': 'Start Course',
    'course.continue': 'Continue Course',
    'course.review': 'Review Course',
    'course.completed': 'Completed',
    'course.difficulty': 'Difficulty',
    'course.duration': 'Time',
    'course.syllabus': 'Syllabus',
    'course.prerequisites': 'Prerequisites',
    'course.what_learn': "What You'll Learn",
    'course.no_lessons': 'No lessons available yet.',
    'lesson.next': 'Next Lesson',
    'lesson.previous': 'Previous Lesson',
    'quiz.submit': 'Submit Answer',
    'quiz.correct': 'Correct!',
    'quiz.incorrect': 'Incorrect',
    'quiz.retry': 'Try Again',
    'progress.completed': 'Completed',
    'progress.of': 'of',
    'search.placeholder': 'Search courses...',
    'search.noResults': 'No results found',
    'badge.earned': 'Badge Earned!',
    'points.earned': 'Points Earned',
    'theme.light': 'Light',
    'theme.dark': 'Dark',
    'theme.system': 'System',
    'catalog.title': 'Course Catalog',
    'catalog.available': 'Available Courses',
    'catalog.empty': 'No courses available yet. Add some courses in the \'courses/\' folder!',
    'catalog.filter_all_categories': 'All Categories',
    'catalog.filter_all_difficulties': 'All Difficulties',
    'catalog.filter_all_durations': 'All Durations',
    'catalog.hero_subtitle': 'Ready to learn? Choose from our interactive courses below and start your journey.',
    'catalog.lessons_inside': 'lessons inside',
    'catalog.lesson_inside': 'lesson inside',
    'profile.back': '« Back to Catalog',
    'profile.account': 'Your Account',
    'profile.update_info': 'Update your basic information',
    'profile.full_name': 'Full Name',
    'profile.email': 'Email Address',
    'profile.saved': '✅ Profile saved successfully!',
    'profile.saving': 'Saving...',
    'profile.save': 'Save Changes',
    'profile.history': 'Metrics & History',
    'profile.score': 'Global Score',
    'profile.score_public': 'Public learner score',
    'profile.in_progress': 'In Progress',
    'profile.completed': 'Completed',
    'profile.points': 'Points',
    'profile.download': 'Download Certificate',
    'profile.no_progress': 'No course progress yet.',
    'profile.badges': 'Badges Earned',
    'profile.no_badges': 'No badges earned yet. Keep learning!',
    'quiz.congratulations': 'Congratulations!',
    'quiz.keep_trying': 'Keep Trying!',
    'quiz.review_answers': 'Review Answers',
    'quiz.question': 'Question',
    'quiz.of': 'of',
    'quiz.your_answer': 'Your answer',
    'quiz.correct_answer': 'Correct answer',
    'quiz.explanation': 'Explanation',
    'quiz.next_question': 'Next Question',
    'quiz.finish': 'Finish Quiz',
    'course.updated': 'Updated',
    'course.previous': 'Previous',
    'course.next': 'Next',
    'course.mark_complete': 'Mark Complete & Next',
    'course.finish': 'Finish Course',
    'course.return_overview': 'Return to Overview',
    'course.not_found': 'Lesson not found.',
    'profile.complete_to_download': 'Complete the course to download',
    'gamification.earned_on': 'Earned on',
    'gamification.current_streak': 'Current Streak',
    'gamification.best_streak': 'Best Streak',
    'gamification.total_points': 'Total Points',
    'gamification.badges_earned': 'Badges Earned',
    'nav.profile': 'User Profile',
    'theme.switch_to': 'Switch to',
    'nav.skip_to_content': 'Skip to content',
    'search.clear': 'Clear search',
    'toc.title': 'On this page',
    'course.contents': 'Course contents',
    'course.close_contents': 'Close course contents',
    'nav.main': 'Main navigation',
    'callout.info': 'Info',
    'callout.warning': 'Warning',
    'callout.tip': 'Tip',
    'callout.danger': 'Danger',
    'callout.success': 'Success',
    'difficulty.beginner': 'Beginner',
    'difficulty.intermediate': 'Intermediate',
    'difficulty.advanced': 'Advanced',
    'search.default_placeholder': 'Search...',
    'video.invalid': 'Invalid video URL or ID',
    'video.load': 'Load video',
    'video.player': 'Video player',
    'image.failed': 'Failed to load image',
    'nav.menu': 'Menu',
    'course.toggle_sidebar': 'Toggle course navigation',
    'course.coming_soon': 'Coming soon',
    'course.coming_soon_message': 'This lesson is not published yet.',
    'access.loading': 'Checking access…',
    'access.sign_in': 'Sign in',
    'access.retry': 'Try again',
    'access.unauthenticated_title': 'Sign in required',
    'access.unauthenticated_message': 'Sign in to see this content.',
    'access.forbidden_title': 'Access denied',
    'access.forbidden_message': 'You do not have permission to see this content.',
    'access.attempts_exceeded_title': 'No attempts left',
    'access.attempts_exceeded_message': 'You have used all the attempts for this content.',
    'access.unavailable_title': 'Content unavailable',
    'access.unavailable_message': 'Access could not be verified. Please try again.',
    'quiz.answer_label': 'Your answer',
    'quiz.attempt_blocked': 'This attempt is not allowed.',
    'quiz.lesson_completed': 'Lesson completed',
    'quiz.take': 'Take the quiz',
    'notifications.label': 'Notifications',
    'notifications.dismiss': 'Dismiss notification',
  },
  es: {
    'nav.home': 'Inicio',
    'nav.courses': 'Cursos',
    'nav.progress': 'Progreso',
    'nav.settings': 'Configuración',
    'course.start': 'Iniciar Curso',
    'course.continue': 'Continuar Curso',
    'course.review': 'Repasar Curso',
    'course.completed': 'Completado',
    'course.difficulty': 'Dificultad',
    'course.duration': 'Tiempo',
    'course.syllabus': 'Temario',
    'course.prerequisites': 'Requisitos Previos',
    'course.what_learn': 'Habilidades a Desarrollar',
    'course.no_lessons': 'Aún no hay lecciones disponibles.',
    'lesson.next': 'Siguiente Lección',
    'lesson.previous': 'Lección Anterior',
    'quiz.submit': 'Enviar Respuesta',
    'quiz.correct': '¡Correcto!',
    'quiz.incorrect': 'Incorrecto',
    'quiz.retry': 'Intentar de Nuevo',
    'progress.completed': 'Completado',
    'progress.of': 'de',
    'search.placeholder': 'Buscar cursos...',
    'search.noResults': 'No se encontraron resultados',
    'badge.earned': '¡Insignia Obtenida!',
    'points.earned': 'Puntos Obtenidos',
    'theme.light': 'Claro',
    'theme.dark': 'Oscuro',
    'theme.system': 'Sistema',
    'catalog.title': 'Catálogo de Cursos',
    'catalog.available': 'Cursos Disponibles',
    'catalog.empty': 'Aún no hay cursos. ¡Añade algunos en la carpeta \'courses/\'!',
    'catalog.filter_all_categories': 'Todas las Categorías',
    'catalog.filter_all_difficulties': 'Todas las Dificultades',
    'catalog.filter_all_durations': 'Todas las Duraciones',
    'catalog.hero_subtitle': '¿Listo para aprender? Elige entre nuestros cursos interactivos y comienza tu viaje.',
    'catalog.lessons_inside': 'lecciones dentro',
    'catalog.lesson_inside': 'lección dentro',
    'profile.back': '« Volver al Catálogo',
    'profile.account': 'Tu Cuenta',
    'profile.update_info': 'Actualiza tu información básica',
    'profile.full_name': 'Nombre Completo',
    'profile.email': 'Correo Electrónico',
    'profile.saved': '✅ ¡Perfil guardado con éxito!',
    'profile.saving': 'Guardando...',
    'profile.save': 'Guardar Cambios',
    'profile.history': 'Métricas e Historial',
    'profile.score': 'Puntaje Global',
    'profile.score_public': 'Puntaje público del estudiante',
    'profile.in_progress': 'En Progreso',
    'profile.completed': 'Completado',
    'profile.points': 'Puntos',
    'profile.download': 'Descargar Certificado',
    'profile.no_progress': 'Sin progreso en cursos aún.',
    'profile.badges': 'Insignias Obtenidas',
    'profile.no_badges': 'Aún no has obtenido insignias. ¡Sigue aprendiendo!',
    'quiz.congratulations': '¡Felicidades!',
    'quiz.keep_trying': '¡Sigue intentándolo!',
    'quiz.review_answers': 'Revisar Respuestas',
    'quiz.question': 'Pregunta',
    'quiz.of': 'de',
    'quiz.your_answer': 'Tu respuesta',
    'quiz.correct_answer': 'Respuesta correcta',
    'quiz.explanation': 'Explicación',
    'quiz.next_question': 'Siguiente Pregunta',
    'quiz.finish': 'Finalizar Quiz',
    'course.updated': 'Actualizado',
    'course.previous': 'Anterior',
    'course.next': 'Siguiente',
    'course.mark_complete': 'Marcar como completado y siguiente',
    'course.finish': 'Finalizar curso',
    'course.return_overview': 'Volver a la vista general',
    'course.not_found': 'Lección no encontrada.',
    'profile.complete_to_download': 'Completa el curso para descargar',
    'gamification.earned_on': 'Obtenido el',
    'gamification.current_streak': 'Racha actual',
    'gamification.best_streak': 'Mejor racha',
    'gamification.total_points': 'Puntos totales',
    'gamification.badges_earned': 'Insignias obtenidas',
    'nav.profile': 'Perfil de usuario',
    'theme.switch_to': 'Cambiar a modo',
    'nav.skip_to_content': 'Saltar al contenido',
    'search.clear': 'Borrar búsqueda',
    'toc.title': 'En esta página',
    'course.contents': 'Contenido del curso',
    'course.close_contents': 'Cerrar el contenido del curso',
    'nav.main': 'Navegación principal',
    'callout.info': 'Información',
    'callout.warning': 'Advertencia',
    'callout.tip': 'Consejo',
    'callout.danger': 'Peligro',
    'callout.success': 'Éxito',
    'difficulty.beginner': 'Principiante',
    'difficulty.intermediate': 'Intermedio',
    'difficulty.advanced': 'Avanzado',
    'search.default_placeholder': 'Buscar...',
    'video.invalid': 'URL o ID de video no válido',
    'video.load': 'Cargar video',
    'video.player': 'Reproductor de video',
    'image.failed': 'No se pudo cargar la imagen',
    'nav.menu': 'Menú',
    'course.toggle_sidebar': 'Mostrar u ocultar la navegación del curso',
    'course.coming_soon': 'Próximamente',
    'course.coming_soon_message': 'Esta lección aún no está publicada.',
    'access.loading': 'Verificando acceso…',
    'access.sign_in': 'Iniciar sesión',
    'access.retry': 'Reintentar',
    'access.unauthenticated_title': 'Inicio de sesión requerido',
    'access.unauthenticated_message': 'Inicia sesión para ver este contenido.',
    'access.forbidden_title': 'Acceso denegado',
    'access.forbidden_message': 'No tienes permiso para ver este contenido.',
    'access.attempts_exceeded_title': 'Sin intentos disponibles',
    'access.attempts_exceeded_message': 'Ya usaste todos los intentos para este contenido.',
    'access.unavailable_title': 'Contenido no disponible',
    'access.unavailable_message': 'No se pudo verificar el acceso. Inténtalo de nuevo.',
    'quiz.answer_label': 'Tu respuesta',
    'quiz.attempt_blocked': 'Este intento no está permitido.',
    'quiz.lesson_completed': 'Lección completada',
    'quiz.take': 'Responder el cuestionario',
    'notifications.label': 'Notificaciones',
    'notifications.dismiss': 'Descartar notificación',
  },
};

/**
 * Initialize i18n with common translations
 */
export function initializeI18n(defaultLanguage = 'en', availableLanguages?: string[]): I18nManager {
  const i18n = createI18n({
    defaultLanguage,
    availableLanguages: [...(availableLanguages || ['en', 'es'])],
  });

  // Add common translations
  Object.entries(COMMON_TRANSLATIONS).forEach(([lang, translations]) => {
    i18n.addTranslations(lang, translations);
  });
  // Having built-in texts for a language does not offer it: only the configuration does.
  if (availableLanguages) {
    i18n.availableLanguages.splice(0, Infinity, ...availableLanguages);
  }

  return i18n;
}
