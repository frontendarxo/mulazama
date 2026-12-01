// Настройки подключения к Supabase.
// Где взять: Supabase Dashboard → Project Settings → API (или Data API).
// anon key — публичный ключ, его можно хранить в браузере: доступ ограничивают RLS-политики из schema.sql.
// service_role key сюда НИКОГДА не вставлять.
window.MULAZAMA_CONFIG = {
  SUPABASE_URL: 'https://mamypeaecktfoxtkrkwy.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1hbXlwZWFlY2t0Zm94dGtya3d5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxMTA5MjYsImV4cCI6MjExMTY4NjkyNn0.e2XylAf7KaLicr4uTgev1Bs78sIqmiJAilB9VRsCLq4',

  // Адрес сайта, куда ведут ссылки из писем (подтверждение почты, сброс пароля).
  // Пусто — используется текущий адрес страницы. Пример: 'https://mulazama.example.com/'
  SITE_URL: '',

  // Если указать домен (например 'alqasimia.ac.ae'), регистрация будет только с университетской почтой.
  // Это проверка в браузере; для строгого ограничения см. README → «Только университетская почта».
  ALLOWED_EMAIL_DOMAIN: ''
};
