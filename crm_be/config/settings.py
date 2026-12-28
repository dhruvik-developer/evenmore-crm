"""
Django settings for the Evenmore ERP backend.

Implements the global conventions of api.md §1 and db.md §1:
  - base path /api/v1, DRF trailing-slash routes
  - JWT bearer auth, 401 (never 403) for an expired token
  - the list envelope with `aggregates`
  - the error body { message, code, detail, field_errors }
"""
from datetime import timedelta
from pathlib import Path
import os

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
# `.env` wins over the shell, except for an explicit DB_NAME: parallel test
# runs (`DB_NAME=sweven_t_x manage.py test`) need their own test database.
_EXPLICIT_DB_NAME = os.environ.get("DB_NAME")
load_dotenv(BASE_DIR / ".env", override=True)
if _EXPLICIT_DB_NAME:
    os.environ["DB_NAME"] = _EXPLICIT_DB_NAME


def env(key, default=None):
    return os.environ.get(key, default)


def env_bool(key, default=False):
    raw = os.environ.get(key)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def env_list(key, default=""):
    raw = os.environ.get(key, default) or ""
    return [item.strip() for item in raw.split(",") if item.strip()]


# Off unless the environment turns it on: a forgotten flag must fail closed,
# never into the debug page (stack traces, settings, SQL).
DEBUG = env_bool("DJANGO_DEBUG", False)
DJANGO_ENV = (env("DJANGO_ENV") or ("development" if DEBUG else "production")).strip().lower()

# The login page's "Test accounts" picker (``GET /auth/test-accounts/``): lists
# the logins of tenants built by ``seed_test_tenant`` -- with their password --
# so a tester can sign in as any role in one click. OFF unless the environment
# explicitly sets TEST_LOGIN_PICKER=True (V2 Phase 13: visitors always see the
# plain Login screen, development included); never enable it on a public
# deployment.
TEST_LOGIN_PICKER = env_bool("TEST_LOGIN_PICKER", False)
# POST /settings/reset-demo-data/ erases a tenant's business data. Off unless
# this is set AND DEBUG is on AND DJANGO_ENV=development (QA 2026-11-26 P0).
ALLOW_DEMO_RESET = env_bool("ALLOW_DEMO_RESET", False)

# Signs every JWT, password-reset token and file link. A key from the repo
# would let anyone mint a token for any user in any tenant, so outside local
# development there is no fallback -- the process refuses to start.
SECRET_KEY = env("DJANGO_SECRET_KEY")
_DEV_ONLY_SECRET_KEY = (
    "django-insecure-development-only-key-must-never-be-used-in-production-0123456789abcdef"
)
if not SECRET_KEY:
    if DJANGO_ENV == "production" or not DEBUG:
        from django.core.exceptions import ImproperlyConfigured

        raise ImproperlyConfigured(
            "DJANGO_SECRET_KEY is required when DEBUG is off. Generate one with: "
            "python -c \"import secrets; print(secrets.token_urlsafe(64))\""
        )
    SECRET_KEY = _DEV_ONLY_SECRET_KEY
elif len(SECRET_KEY) < 32:
    from django.core.exceptions import ImproperlyConfigured
    raise ImproperlyConfigured("DJANGO_SECRET_KEY must be at least 32 characters long to satisfy cryptographic requirements (RFC 7518).")
elif len(SECRET_KEY) < 50 and not DEBUG:
    # Django's deploy check requires at least 50 characters in production.
    from django.core.exceptions import ImproperlyConfigured
    raise ImproperlyConfigured("DJANGO_SECRET_KEY must be at least 50 characters long in production.")

SECRET_KEY_FALLBACKS = [
    k.strip() for k in env_list("DJANGO_SECRET_KEY_FALLBACKS", "") if k.strip() and k.strip() != SECRET_KEY
]
if DEBUG and _DEV_ONLY_SECRET_KEY != SECRET_KEY:
    SECRET_KEY_FALLBACKS.append(_DEV_ONLY_SECRET_KEY)

ALLOWED_HOSTS = env_list("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1,testserver")
if DEBUG and "*" not in ALLOWED_HOSTS:
    ALLOWED_HOSTS.append("*")
elif not DEBUG and "*" in ALLOWED_HOSTS:
    ALLOWED_HOSTS = [h for h in ALLOWED_HOSTS if h != "*"] or ["localhost", "127.0.0.1"]

INSTALLED_APPS = [
    # First, so `manage.py runserver` serves the ASGI app -- Django plus the
    # Socket.IO server mounted in config/asgi.py (apps/core/realtime.py).
    "daphne",
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "django.contrib.postgres",
    # third party
    "rest_framework",
    "django_filters",
    "corsheaders",
    "drf_spectacular",
    # project
    "apps.core",
    "apps.accounts",
    "apps.masters",
    "apps.crm",
    "apps.chat",
    "apps.reports",
    "apps.hrms",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    # Clears the per-request tenant afterwards (db.md §1.3).
    "apps.core.tenancy.TenantMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": env("DB_NAME"),
        "USER": env("DB_USER", "postgres"),
        "PASSWORD": env("DB_PASSWORD"),
        "HOST": env("DB_HOST", "localhost"),
        "PORT": env("DB_PORT", "5432"),
        # 0 = close at the end of each request. Under ASGI (daphne, which also
        # serves `runserver`), Django runs each request's sync code on its own
        # thread, so a persistent connection per thread piles up until Postgres
        # refuses new clients ("too many clients already"). Raise this only for
        # a WSGI deployment; under ASGI put a pooler (pgbouncer) in front instead.
        "CONN_MAX_AGE": int(env("DB_CONN_MAX_AGE", "0")),
    }
}

AUTH_USER_MODEL = "accounts.User"

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {
        "NAME": "django.contrib.auth.password_validation.MinimumLengthValidator",
        "OPTIONS": {"min_length": 8},
    },
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

# auth.E003 wants USERNAME_FIELD globally unique. db.md §2.2 scopes it per
# tenant (`unique (client_id, email)`) because the same address may legitimately
# belong to two tenants. Authentication resolves the tenant before the user
# (apps.accounts.views.LoginView), so global uniqueness is not required -- and
# enforcing it would make tenant isolation leak into the login form.
SILENCED_SYSTEM_CHECKS = ["auth.E003"]

LANGUAGE_CODE = "en-us"
TIME_ZONE = env("DJANGO_TIME_ZONE", "Asia/Kolkata")
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
MEDIA_URL = "media/"
MEDIA_ROOT = BASE_DIR / "media"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# --------------------------------------------------------------------------
# Rate Limiting & Proxy Configuration (api.md §1.5)
# --------------------------------------------------------------------------
LOGIN_RATE_LIMIT = env("LOGIN_RATE_LIMIT", "60/minute" if DEBUG else "30/minute")
ENABLE_DOCS = env_bool("ENABLE_DOCS", DEBUG)
LOGIN_FAILED_RATE_LIMIT = env("LOGIN_FAILED_RATE_LIMIT", "10/10minute")
AUTHENTICATED_RATE_LIMIT = env("AUTHENTICATED_RATE_LIMIT", "2000/minute" if DEBUG else "120/minute")
ANONYMOUS_RATE_LIMIT = env("ANONYMOUS_RATE_LIMIT", "500/minute" if DEBUG else "30/minute")
PASSWORD_RESET_RATE_LIMIT = env("PASSWORD_RESET_RATE_LIMIT", "3/15minute")
OTP_VERIFY_RATE_LIMIT = env("OTP_VERIFY_RATE_LIMIT", "5/10minute")
TOKEN_REFRESH_RATE_LIMIT = env("TOKEN_REFRESH_RATE_LIMIT", "10/10minute")  # per sign-in session
TOKEN_REFRESH_IP_RATE_LIMIT = env("TOKEN_REFRESH_IP_RATE_LIMIT", "300/10minute")
SENSITIVE_ACTION_RATE_LIMIT = env("SENSITIVE_ACTION_RATE_LIMIT", "10/10minute")
ACCOUNT_LOCKOUT_ATTEMPTS = int(env("ACCOUNT_LOCKOUT_ATTEMPTS", "5"))
ACCOUNT_LOCKOUT_MINUTES = int(env("ACCOUNT_LOCKOUT_MINUTES", "15"))

NUM_PROXIES = int(env("NUM_PROXIES", "0")) if env("NUM_PROXIES") else None
TRUSTED_PROXIES = env_list("TRUSTED_PROXIES", "")

# --------------------------------------------------------------------------
# DRF (api.md §1.3 - §1.5)
# --------------------------------------------------------------------------
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "apps.accounts.authentication.TenantJWTAuthentication",
    ),
    "DEFAULT_PERMISSION_CLASSES": ("apps.core.permissions.IsAuthenticatedInTenant",),
    "DEFAULT_PAGINATION_CLASS": "apps.core.pagination.EnvelopePagination",
    "PAGE_SIZE": 25,
    "DEFAULT_FILTER_BACKENDS": (
        "apps.core.filters.StandardListFilterBackend",
        "rest_framework.filters.SearchFilter",
        "rest_framework.filters.OrderingFilter",
    ),
    "EXCEPTION_HANDLER": "apps.core.exceptions.api_exception_handler",
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "DEFAULT_RENDERER_CLASSES": ("rest_framework.renderers.JSONRenderer",),
    # api.md §1.6 -- money is a number with 2 decimals, never a formatted string.
    "COERCE_DECIMAL_TO_STRING": False,
    "DEFAULT_THROTTLE_CLASSES": (
        "apps.core.throttling.SafeAnonRateThrottle",
        "apps.core.throttling.SafeUserRateThrottle",
    ),
    "DEFAULT_THROTTLE_RATES": {
        "anon": ANONYMOUS_RATE_LIMIT,
        "user": AUTHENTICATED_RATE_LIMIT,
        "login": LOGIN_RATE_LIMIT,
        "login_failed": LOGIN_FAILED_RATE_LIMIT,
        "password_reset": PASSWORD_RESET_RATE_LIMIT,
        "otp_verify": OTP_VERIFY_RATE_LIMIT,
        "token_refresh": TOKEN_REFRESH_RATE_LIMIT,
        "token_refresh_ip": TOKEN_REFRESH_IP_RATE_LIMIT,
        "sensitive_action": SENSITIVE_ACTION_RATE_LIMIT,
        # Public/unauthenticated surfaces: quotation links, proof links, careers,
        # public lead forms (api.md §5.3, §9.7, §10.6, §11.5).
        "public": "60/min",
        "public_write": "10/min",
    },
    "NUM_PROXIES": NUM_PROXIES,
}

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=int(env("ACCESS_TOKEN_MINUTES", "15"))),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=int(env("REFRESH_TOKEN_DAYS", "14"))),
    "ROTATE_REFRESH_TOKENS": False,
    "AUTH_HEADER_TYPES": ("Bearer",),
    "USER_ID_FIELD": "id",
    "USER_ID_CLAIM": "user_id",
    "TOKEN_TYPE_CLAIM": "token_type",
}

SPECTACULAR_SETTINGS = {
    "TITLE": "Evenmore ERP API",
    "DESCRIPTION": "Unified ERP / CRM / HRMS / PMS backend for Sweven Fabricators.",
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
    "SCHEMA_PATH_PREFIX": "/api/v1",
    "COMPONENT_SPLIT_REQUEST": True,
}

# --------------------------------------------------------------------------
# CORS (api-integration.md blocker 6)
# --------------------------------------------------------------------------
CORS_ALLOWED_ORIGINS = env_list(
    "CORS_ALLOWED_ORIGINS",
    "http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174,http://192.168.1.26:5174,http://localhost:3000,http://127.0.0.1:3000,http://localhost:8080",
)
if DEBUG:
    CORS_ALLOWED_ORIGIN_REGEXES = [
        r"^http://localhost:\d+$",
        r"^http://127\.0\.0\.1:\d+$",
    ]
CORS_ALLOW_CREDENTIALS = False
CORS_ALLOW_HEADERS = (
    "accept",
    "authorization",
    "content-type",
    "origin",
    "user-agent",
    "x-requested-with",
    "x-tenant-id",
    "idempotency-key",
    "if-unmodified-since",
    # The proof viewer probes a signed file URL with a 1-byte Range GET.
    "range",
    # Kiosk hardware device & administrator headers
    "x-kiosk-device-id",
    "x-kiosk-device-key",
    "x-admin-pin",
)
CORS_EXPOSE_HEADERS = ("last-modified", "idempotency-replayed")

# Kiosk hardware device & administrator default PIN
KIOSK_ADMIN_PIN = env("KIOSK_ADMIN_PIN", "1234" if DEBUG else None)

# --------------------------------------------------------------------------
# Transport security (`manage.py check --deploy`). The API authenticates with
# a bearer header, so cookies only matter for /django-admin/, but they must
# still never travel over plain HTTP outside development.
# --------------------------------------------------------------------------
SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = "DENY"
SESSION_COOKIE_SECURE = env_bool("DJANGO_SESSION_COOKIE_SECURE", not DEBUG)
CSRF_COOKIE_SECURE = env_bool("DJANGO_CSRF_COOKIE_SECURE", not DEBUG)
SESSION_COOKIE_HTTPONLY = True
CSRF_COOKIE_HTTPONLY = False
SESSION_COOKIE_SAMESITE = env("DJANGO_SESSION_COOKIE_SAMESITE", "Lax")
CSRF_COOKIE_SAMESITE = env("DJANGO_CSRF_COOKIE_SAMESITE", "Lax")
SECURE_REFERRER_POLICY = env("DJANGO_SECURE_REFERRER_POLICY", "strict-origin-when-cross-origin")
SECURE_BROWSER_XSS_FILTER = True
CSRF_TRUSTED_ORIGINS = env_list("DJANGO_CSRF_TRUSTED_ORIGINS", "")
# HTTPS redirect and HSTS are opt-in: turning them on before TLS is in front of
# the app locks browsers out of the site, so the deployment decides.
SECURE_SSL_REDIRECT = env_bool("DJANGO_SECURE_SSL_REDIRECT", False)
SECURE_HSTS_SECONDS = int(env("DJANGO_SECURE_HSTS_SECONDS", "0"))
SECURE_HSTS_INCLUDE_SUBDOMAINS = env_bool("DJANGO_SECURE_HSTS_INCLUDE_SUBDOMAINS", False)
SECURE_HSTS_PRELOAD = env_bool("DJANGO_SECURE_HSTS_PRELOAD", False)
if env_bool("DJANGO_SECURE_PROXY_SSL_HEADER", False):
    # Only behind a proxy that overwrites X-Forwarded-Proto on every request.
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

# --------------------------------------------------------------------------
# Application settings
# --------------------------------------------------------------------------
API_BASE_PATH = "/api/v1"
#: Where emailed links (account invites) point -- the web app, not this API.
FRONTEND_URL = env("FRONTEND_URL", "http://localhost:5173").rstrip("/")
FILE_STORAGE_BACKEND = env("FILE_STORAGE_BACKEND", "local")
FILE_MAX_BYTES = int(env("FILE_MAX_BYTES", str(25 * 1024 * 1024)))
PMS_PROOF_MAX_BYTES = int(env("PMS_PROOF_MAX_BYTES", str(50 * 1024 * 1024)))
UPLOAD_URL_TTL_SECONDS = 900
#: Signed file download/preview URLs (``previewUrl`` on PMS documents). Long
#: enough that a cached project still previews after days, not just an hour.
# Socket.IO (apps/core/realtime.py). Leave empty for one process; behind several
# workers, a Redis URL lets every worker reach every socket (install `redis`).
SOCKETIO_MESSAGE_QUEUE = env("SOCKETIO_MESSAGE_QUEUE", "")

FILE_DOWNLOAD_TTL_SECONDS = int(env("FILE_DOWNLOAD_TTL_SECONDS", str(7 * 24 * 3600)))
PUBLIC_SHARE_DEFAULT_EXPIRY_DAYS = 14
EXCHANGE_RATE_URL = env("EXCHANGE_RATE_URL", "https://open.er-api.com/v6/latest/USD")
EXCHANGE_RATE_CACHE_SECONDS = 24 * 60 * 60

# --------------------------------------------------------------------------
# Lead Ads Webhooks (Meta / Facebook / Instagram)
# --------------------------------------------------------------------------
META_APP_ID = env("META_APP_ID", "")
META_APP_SECRET = env("META_APP_SECRET", "")
META_WEBHOOK_VERIFY_TOKEN = env("META_WEBHOOK_VERIFY_TOKEN", "")
META_GRAPH_API_VERSION = env("META_GRAPH_API_VERSION", "v21.0")

# --------------------------------------------------------------------------
# Email configuration
# --------------------------------------------------------------------------
EMAIL_BACKEND = env(
    "EMAIL_BACKEND",
    "django.core.mail.backends.console.EmailBackend" if DEBUG else "django.core.mail.backends.smtp.EmailBackend",
)
EMAIL_HOST = env("EMAIL_HOST", "smtp.gmail.com")
EMAIL_PORT = int(env("EMAIL_PORT", "587"))
EMAIL_USE_TLS = env_bool("EMAIL_USE_TLS", True)
EMAIL_USE_SSL = env_bool("EMAIL_USE_SSL", False)
EMAIL_HOST_USER = env("EMAIL_HOST_USER", "")
EMAIL_HOST_PASSWORD = env("EMAIL_HOST_PASSWORD", "")
DEFAULT_FROM_EMAIL = env(
    "DEFAULT_FROM_EMAIL",
    f"Evenmore ERP <{EMAIL_HOST_USER}>" if EMAIL_HOST_USER else "Evenmore ERP <noreply@evenmore.io>",
)
EMAIL_TIMEOUT = int(env("EMAIL_TIMEOUT", "10"))

# --------------------------------------------------------------------------
# Cache configuration (Redis / Multi-worker support)
# --------------------------------------------------------------------------
REDIS_URL = env("REDIS_URL") or env("CACHE_URL")
CACHE_BACKEND = env("CACHE_BACKEND")
if CACHE_BACKEND:
    CACHES = {
        "default": {
            "BACKEND": CACHE_BACKEND,
            "LOCATION": env("CACHE_LOCATION", "evenmore-erp"),
        }
    }
elif REDIS_URL:
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.redis.RedisCache",
            "LOCATION": REDIS_URL,
        }
    }
elif DEBUG:
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
            "LOCATION": "evenmore-erp",
        }
    }
else:
    # LocMem is per process: behind several workers each one kept its own
    # login-throttle counters, so the failed-login limit never tripped (QA
    # 2026-11-26: 12 bad logins, no 429). Without Redis, fall back to a file
    # cache every worker on the host shares. Set REDIS_URL for several hosts.
    import tempfile

    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.filebased.FileBasedCache",
            "LOCATION": env(
                "CACHE_LOCATION", os.path.join(tempfile.gettempdir(), "evenmore-erp-cache")
            ),
            "OPTIONS": {"MAX_ENTRIES": 20000},
        }
    }

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "simple": {"format": "{levelname} {asctime} {name} {message}", "style": "{"}
    },
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "simple"}},
    "root": {"handlers": ["console"], "level": "INFO"},
    "loggers": {
        "django.db.backends": {
            "level": "WARNING",
            "handlers": ["console"],
            "propagate": False,
        },
    },
}

# --------------------------------------------------------------------------
# Lead-source integrations (Meta Lead Ads, Meta CAPI, Shopify, Google Ads)
# --------------------------------------------------------------------------
META_WEBHOOK_VERIFY_TOKEN = env("META_WEBHOOK_VERIFY_TOKEN", "")
META_APP_SECRET = env("META_APP_SECRET", "")
META_GRAPH_API_VERSION = env("META_GRAPH_API_VERSION", "v21.0")
META_CAPI_WEBHOOK_SECRET = env("META_CAPI_WEBHOOK_SECRET", "")
SHOPIFY_WEBHOOK_SECRET = env("SHOPIFY_WEBHOOK_SECRET", "")
GOOGLE_ADS_WEBHOOK_SECRET = env("GOOGLE_ADS_WEBHOOK_SECRET", "")
LEAD_WEBHOOK_ASYNC = env_bool("LEAD_WEBHOOK_ASYNC", True)
LEAD_AUTO_SYNC_ENABLED = env_bool("LEAD_AUTO_SYNC_ENABLED", True)
ALLOW_PUBLIC_SIGNUP = env_bool("ALLOW_PUBLIC_SIGNUP", False)
ENABLE_DJANGO_ADMIN = env_bool("ENABLE_DJANGO_ADMIN", False)
LEAD_SYNC_INTERVAL_SECONDS = int(env("LEAD_SYNC_INTERVAL_SECONDS", "300") or 300)
