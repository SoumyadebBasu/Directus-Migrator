# Directus Instance Migration Tool

A powerful, deadlock-proof, edge-case-hardened Single Page Application (SPA) designed to seamlessly migrate Directus schema, assets, and data between entirely different instances.

> **Note:** This tool was developed interactively using Google AI Studio. It is a product of AI-assisted engineering and iterative debugging!

## What It Does (Features)

- **Moves Your Data Structure:** Safely copies your tables, fields, and collections from one Directus server to another without messing up any internal system settings.
- **Keeps Dependencies Intact:** If you have items linked together (like a blog post with a gallery of images, or articles linked to authors), this tool safely rebuilds those complex links on the new server without breaking.
- **Protects Your Passwords & Logins:** It intentionally skips moving over user permissions. This ensures you never accidentally lock yourself out of your new database, and your destination's admin users stay safe.
- **Copies Actual Files:** It doesn't just move text; it physically downloads and uploads your images, PDFs, and other assets to the new server.
- **Optional "Fresh Start" Mode:** Includes a clear toggle to completely erase your destination server and start fresh before moving your data over (bundled with plenty of warnings so you don't do it by accident!).
- **Double-Checks Its Work:** After the move is finished, it recounts all the records on both servers to give you peace of mind that every single item made it over successfully.
- **Clear Visual Feedback:** Features a sleek, beautiful control center that shows you exactly what it's working on, step-by-step, so you're never left guessing.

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
1. Download the exported repository ZIP or clone the release to your local machine.
2. Open your terminal and navigate into the extracted folder:
   ```bash
   cd ./Directus-Migrator-v1.0.1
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
