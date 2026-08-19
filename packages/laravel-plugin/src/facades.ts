/**
 * Fase 4.1: well-known Laravel Facade short name → the real class its
 * `getFacadeAccessor()` ultimately resolves to. Laravel's built-in facades are
 * extremely stable, publicly documented conventions — statically evaluating
 * each Facade class's `getFacadeAccessor()` PHP method body would need that
 * class indexed (typically in `vendor/`, which workspace scans skip) and would
 * be far more fragile than mirroring this mapping, the same approach
 * `barryvdh/laravel-ide-helper` and PHPStorm's own Laravel plugin use.
 */
export const FACADE_TARGET_CLASSES: Record<string, string> = {
  App: "Illuminate\\Foundation\\Application",
  Artisan: "Illuminate\\Contracts\\Console\\Kernel",
  Auth: "Illuminate\\Auth\\AuthManager",
  Blade: "Illuminate\\View\\Compilers\\BladeCompiler",
  Broadcast: "Illuminate\\Contracts\\Broadcasting\\Factory",
  Bus: "Illuminate\\Contracts\\Bus\\Dispatcher",
  Cache: "Illuminate\\Cache\\CacheManager",
  Config: "Illuminate\\Config\\Repository",
  Cookie: "Illuminate\\Cookie\\CookieJar",
  Crypt: "Illuminate\\Encryption\\Encrypter",
  DB: "Illuminate\\Database\\DatabaseManager",
  Event: "Illuminate\\Events\\Dispatcher",
  File: "Illuminate\\Filesystem\\Filesystem",
  Gate: "Illuminate\\Contracts\\Auth\\Access\\Gate",
  Hash: "Illuminate\\Hashing\\HashManager",
  Http: "Illuminate\\Http\\Client\\Factory",
  Lang: "Illuminate\\Translation\\Translator",
  Log: "Illuminate\\Log\\LogManager",
  Mail: "Illuminate\\Mail\\Mailer",
  Notification: "Illuminate\\Notifications\\ChannelManager",
  Password: "Illuminate\\Auth\\Passwords\\PasswordBrokerManager",
  Queue: "Illuminate\\Queue\\QueueManager",
  Redirect: "Illuminate\\Routing\\Redirector",
  Redis: "Illuminate\\Redis\\RedisManager",
  Request: "Illuminate\\Http\\Request",
  Response: "Illuminate\\Routing\\ResponseFactory",
  Route: "Illuminate\\Routing\\Router",
  Schema: "Illuminate\\Database\\Schema\\Builder",
  Session: "Illuminate\\Session\\SessionManager",
  Storage: "Illuminate\\Filesystem\\FilesystemManager",
  URL: "Illuminate\\Routing\\UrlGenerator",
  Validator: "Illuminate\\Validation\\Factory",
  View: "Illuminate\\View\\Factory",
};

export function resolveFacadeTargetClass(shortName: string): string | undefined {
  return FACADE_TARGET_CLASSES[shortName];
}
