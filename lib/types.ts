export type Category = "공공도서관" | "야경명소" | "장난감도서관";

export interface Facility {
  id: string;
  name: string;
  category: Category;
  district: string;
  address: string;
  phone: string;
  hours: string;
  lat: number;
  lng: number;
}

export const CATEGORIES: Category[] = ["공공도서관", "야경명소", "장난감도서관"];

export const CATEGORY_COLORS: Record<Category, string> = {
  공공도서관: "#2563eb",
  야경명소: "#7c3aed",
  장난감도서관: "#ec4899",
};
