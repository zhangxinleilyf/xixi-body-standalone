// Keep model output, review editor and legacy API aligned with backend/review_content.py.
export const MAX_REVIEW_LENGTH = 12000;
export const MAX_REVIEW_REQUEST_BYTES = 160000;
export const reviewLength = value => typeof value === 'string' ? Array.from(value.trim()).length : 0;
export const validReviewContent = value => reviewLength(value) > 0 && reviewLength(value) <= MAX_REVIEW_LENGTH;
