# Directus Instance Migration Tool

A powerful, deadlock-proof, edge-case-hardened Single Page Application (SPA) designed to seamlessly migrate Directus schema, assets, and data between entirely different instances.

> **Note:** This tool was developed interactively using Google AI Studio. It is a product of AI-assisted engineering and iterative debugging!

## Features

- **Schema Migration:** Safely migrates custom schemas and collections, gracefully skipping internal system conflicts.
- **Relational Integrity:** Resolves complex cross-relational deadlocks (specifically handling Directus `alias` constraints) ensuring `O2M` / `M2M` relationships (like child image arrays) are perfectly preserved natively without orphans.
- **Authentication Safety Nets:** Purposefully avoids syncing `directus_permissions` to prevent accidental logic-locks on your new deployment and preserves your destination Super Admin's static API Tokens.
- **Asset Transfer:** Direct physical binary file download/upload between the source and destination instances.
- **Wipe Destination Strategy:** Provides an optional, aggressively visually-guarded "Clean Instance" toggle sequence to purge the destination instance's data before syncing.
- **Post-Migration Validation:** Includes a secondary pass after the migration to read the live Database row counts and confirm parity.
- **Live Telemetry UI:** A technical `Bridge_Command_Module` themed terminal UI built with Framer Motion, mapping visual indicators to the exact phase of the process.

## Tech Stack

This framework is completely portable and executes its requests client-side directly against the Directus REST APIs:

- **Framework:** React 19 (via Vite)
- **Language:** TypeScript
- **Styling:** Tailwind CSS (v4)
- **Data Transfer:** Axios
- **Animations:** Framer Motion (`motion/react`)
- **Icons:** Lucide React

## Getting Started

### Prerequisites
- Node.js (v18 or higher recommended)

### Installation
1. Clone or download the repository to your local machine.
2. Open your terminal in the extracted folder:
   ```bash
   cd ./react-example
   ```
3. Install package dependencies:
   ```bash
   npm install
   ```
4. Start the interactive dev server:
   ```bash
   npm run dev
   ```
5. Open your browser to the URL displayed in your terminal (usually `http://localhost:3000`).

## Required Post-Migration Configuration

Because this tool safely skips the hidden permissions and policy bindings during migration, Directus defaults all your ported custom collections to **Private (Admin-Only)**. Your frontend application will be denied access until you expose them.

After the migration interface reads **"Confirmed Safe"**:
1. Log into your **Destination** Directus UI.
2. Navigate to **Settings Mode** -> **Access Policies** (or Roles in older builds).
3. Open the **Public** policy.
4. Click the checkmarks to reinstate **Read Access** over your newly migrated items.

---
Built with Google AI Studio.
