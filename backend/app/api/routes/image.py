"""Image upload, retrieval, and cleanup endpoints."""

import logging

from fastapi import APIRouter, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse

from app.schemas.detection import DeleteImageResponse, ImageUploadResponse
from app.utils.image_utils import (
    delete_image_workspace,
    get_original_image_path,
    validate_and_store_upload,
)

logger = logging.getLogger("piiguard.api.image")
router = APIRouter(prefix="/api/images", tags=["images"])


@router.post("/upload", response_model=ImageUploadResponse, status_code=status.HTTP_201_CREATED)
async def upload_image(file: UploadFile = File(...)) -> ImageUploadResponse:
    """Upload, validate, EXIF-normalize, and locally store an image for processing."""
    metadata = await validate_and_store_upload(file)
    logger.info(
        "Uploaded image_id=%s dimensions=%sx%s format=%s",
        metadata["image_id"],
        metadata["width"],
        metadata["height"],
        metadata["format"],
    )
    return ImageUploadResponse(
        image_id=metadata["image_id"],
        filename=metadata["filename"],
        width=metadata["width"],
        height=metadata["height"],
        format=metadata["format"],
        size_bytes=metadata["size_bytes"],
    )


@router.get("/{image_id}/original")
async def get_original_image(image_id: str) -> FileResponse:
    """Serve the locally stored, EXIF-normalized original image."""
    path = get_original_image_path(image_id)
    return FileResponse(path=str(path), media_type="image/png")


@router.delete("/{image_id}", response_model=DeleteImageResponse)
async def delete_image(image_id: str) -> DeleteImageResponse:
    """Delete all temporary local files associated with an image session."""
    deleted = delete_image_workspace(image_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Image not found or already deleted.",
        )
    logger.info("Deleted temporary workspace image_id=%s", image_id)
    return DeleteImageResponse(image_id=image_id, deleted=True)
