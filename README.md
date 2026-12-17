## About the web app

This is the wholesale platform for Daydream Drinks. Its primary purpose is to
give approved customers a convenient way to purchase drinks by the case.

## Tech stack

- React
- TypeScript

## Project structure

```text
drink-daydream/
├── public/
│   ├── images/                 # Product images used by the storefront
│   ├── lib/                    # Browser-side support scripts
│   └── _redirects              # Netlify SPA route fallback
├── src/
│   ├── assets/                 # Fonts and other imported assets
│   ├── components/
│   │   ├── enquiry-components/ # Wholesale and event enquiry flows
│   │   └── landing-components/ # Landing-page sections and animations
│   ├── lib/
│   │   ├── portal.ts           # Supabase Edge Function client helpers
│   │   └── session.tsx         # Authentication and route access guards
│   ├── pages/
│   │   ├── account/            # Customer dashboard, shop, orders, and profile
│   │   ├── admin/              # Customer approvals and store management
│   │   ├── enquiry/            # Customer access request page
│   │   ├── landing/            # Public landing page
│   │   ├── login/              # Customer and administrator sign-in
│   │   └── set-password/       # Password setup flow for approved accounts
│   ├── routes/                 # Application route definitions
│   ├── types/                  # Shared enquiry and commerce TypeScript types
│   ├── App.tsx                 # Root application component
│   └── main.tsx                # React entry point
├── supabase/
│   ├── functions/
│   │   ├── _shared/            # Shared validation, Stripe, and request helpers
│   │   ├── commerce/           # Catalog, checkout, shipping, and order API
│   │   ├── portal/             # Access requests and approval API
│   │   └── stripe-webhook/     # Stripe payment and invoice event handler
│   ├── migrations/             # Database schema and feature migrations
│   ├── config.toml             # Supabase CLI and Edge Function configuration
│   ├── SETUP.md                # Supabase, email, and Stripe setup guide
│   └── supabase.ts             # Frontend Supabase client
├── index.html                  # Vite HTML entry point
├── package.json                # Scripts and JavaScript dependencies
├── vite.config.ts              # Vite configuration
├── tsconfig*.json              # TypeScript configurations
└── eslint.config.js            # ESLint configuration
```
s
