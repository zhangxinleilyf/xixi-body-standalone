"""Shared limit for model drafts and user-confirmed review content."""
MAX_REVIEW_LENGTH = 12000
MAX_REVIEW_REQUEST_BYTES = 160000
REVIEW_CONTENT_ERROR = f"请输入1至{MAX_REVIEW_LENGTH}字复盘"


def valid_review_content(content):
    return isinstance(content, str) and 0 < len(content.strip()) <= MAX_REVIEW_LENGTH
