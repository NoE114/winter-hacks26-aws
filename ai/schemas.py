"""Pydantic schemas for the structured recipe output.

Matches the Shared Integration Contract recipe schema in README.md.
Pydantic V2 style.
"""


from pydantic import BaseModel, Field, field_validator, model_validator


class Ingredient(BaseModel):
    name: str = Field(..., min_length=1, description="Ingredient name")
    quantity: str | None = Field(
        None, description="Quantity as stated or estimated; null when unknown"
    )
    measurement_status: str = Field(
        ..., description="One of: stated, estimated, unknown"
    )

    @field_validator("measurement_status")
    @classmethod
    def _validate_measurement_status(cls, v: str) -> str:
        allowed = {"stated", "estimated", "unknown"}
        if v not in allowed:
            raise ValueError(f"measurement_status must be one of {allowed}")
        return v

    @model_validator(mode="after")
    def check_quantity(self):
        if (self.quantity is None) != (self.measurement_status == "unknown"):
            raise ValueError("Only unknown quantities must be null")
        return self


class Step(BaseModel):
    step: int = Field(..., description="1-based step number")
    instruction: str = Field(..., min_length=1, description="Beginner-friendly instruction")
    visual_cue: str | None = Field(
        None, description="Visible cooking cue, null if none observed"
    )
    start_seconds: float = Field(..., ge=0, allow_inf_nan=False, description="Segment start timestamp")
    end_seconds: float = Field(..., ge=0, allow_inf_nan=False, description="Segment end timestamp")
    needs_confirmation: bool = Field(
        False, description="True when a measurement or cue is uncertain"
    )

    @field_validator("end_seconds")
    @classmethod
    def _end_after_start(cls, v: float, info) -> float:
        if info.data is not None and "start_seconds" in info.data and v < info.data["start_seconds"]:
            raise ValueError("end_seconds must be >= start_seconds")
        return v


class Recipe(BaseModel):
    job_id: str = Field(..., description="Processing job id")
    title: str = Field(..., min_length=1, description="Recipe title")
    ingredients: list[Ingredient] = Field(
        default_factory=list, description="List of ingredients"
    )
    steps: list[Step] = Field(
        min_length=1, description="Ordered cooking steps"
    )

    @field_validator("steps")
    @classmethod
    def _steps_ordered(cls, v: list[Step]) -> list[Step]:
        for i, step in enumerate(v, start=1):
            if step.step != i:
                raise ValueError("steps must be numbered 1..N in order")
            if i > 1 and step.start_seconds < v[i - 2].start_seconds:
                raise ValueError("Step timestamps must be chronological")
        return v


class Observation(BaseModel):
    start_seconds: float = Field(ge=0, allow_inf_nan=False)
    end_seconds: float = Field(ge=0, allow_inf_nan=False)
    observation: str = Field(min_length=1)

    @model_validator(mode="after")
    def check_interval(self):
        if self.end_seconds < self.start_seconds:
            raise ValueError("Reversed observation")
        return self


class AnalysisResult(BaseModel):
    job_id: str
    video_actions: list[str] = Field(default_factory=list)
    gestures: list[str] = Field(default_factory=list)
    utensils: list[str] = Field(default_factory=list)
    ingredients_observed: list[str] = Field(default_factory=list)
    cooking_cues: list[str] = Field(default_factory=list)
    timestamped_observations: list[Observation] = Field(default_factory=list)
