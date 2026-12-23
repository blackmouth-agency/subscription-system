import axios from "axios";

// Cliente HTTP de la API del Worker (`/api`, mismo origen): la cookie de
// sesión de Better Auth va sola en cada petición.
export const api = axios.create({ baseURL: "/api" });
