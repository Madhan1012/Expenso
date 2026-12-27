from datetime import date
from typing import Optional

from pydantic import BaseModel, Field


class AccountCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    type: str = Field(min_length=1, max_length=50)
    opening_balance: float = Field(default=0, ge=0)


class TransactionCreate(BaseModel):
    account_id: int
    kind: str = Field(pattern="^(income|expense)$")
    name: str = Field(min_length=1, max_length=200)
    amount: float = Field(gt=0)
    date: date
    category: str = Field(default="General", max_length=50)


class TransactionUpdate(BaseModel):
    account_id: int | None = None
    kind: str | None = Field(default=None, pattern="^(income|expense)$")
    name: str | None = Field(default=None, min_length=1, max_length=200)
    amount: float | None = Field(default=None, gt=0)
    date: Optional[date] = None
    category: str | None = Field(default=None, max_length=50)


RECURRENCE_VALUES = (
    "daily_1", "daily_2", "daily_3", "daily_4", "daily_5", "daily_6",
    "weekly", "monthly", "yearly",
)


class RecurringCreate(BaseModel):
    account_id: int
    title: str = Field(min_length=1, max_length=200)
    amount: float = Field(gt=0)
    kind: str = Field(default="expense", pattern="^(income|expense)$")
    category: str = Field(default="General", max_length=50)
    start_date: date
    recurrence: str = Field(pattern="^(daily_[1-6]|weekly|monthly|yearly)$")


class RecurringUpdate(BaseModel):
    active: bool | None = None


class DeadlineCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=1000)
    amount: float = Field(default=0, ge=0)
    due_date: date


class SettingUpdate(BaseModel):
    value: str = Field(default="", max_length=1000)


class BudgetCreate(BaseModel):
    # Either an explicit start/end period (any timing) or a legacy calendar month.
    month: str | None = Field(default=None, pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    category: str = Field(default="Overall", max_length=50)
    account_id: int | None = None
    limit_amount: float = Field(gt=0)
    note: str = Field(default="", max_length=500)


class BudgetUpdate(BaseModel):
    month: str | None = Field(default=None, pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    category: str | None = Field(default=None, max_length=50)
    account_id: int | None = None
    limit_amount: float | None = Field(default=None, gt=0)
    note: str | None = Field(default=None, max_length=500)


class BudgetAllocation(BaseModel):
    category: str = Field(min_length=1, max_length=50)
    limit_amount: float = Field(gt=0)


class BudgetPeriodUpsert(BaseModel):
    start_date: date
    end_date: date
    total_limit: float | None = Field(default=None, gt=0)
    note: str = Field(default="", max_length=500)
    allocations: list[BudgetAllocation] = Field(default_factory=list)


class SimPlanAllocation(BaseModel):
    category: str = Field(min_length=1, max_length=50)
    amount: float = Field(default=0, ge=0)


class SimPlanCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    total: float = Field(gt=0)
    allocations: list[SimPlanAllocation] = Field(default_factory=list)


class SimPlanUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    total: float = Field(gt=0)
    allocations: list[SimPlanAllocation] = Field(default_factory=list)


INVESTMENT_TYPES = (
    "SIP", "Mutual Fund", "Stock", "Bond", "IPO",
    "FD", "PPF/EPF", "Gold", "Other",
)


class InvestmentCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    type: str = Field(default="Other", max_length=20)
    invested: float = Field(default=0, ge=0)
    current_value: float = Field(default=0, ge=0)
    monthly_contribution: float = Field(default=0, ge=0)
    expected_return: float = Field(default=0, ge=-100, le=200)
    start_date: Optional[date] = None
    notes: str = Field(default="", max_length=1000)


class InvestmentUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    type: str | None = Field(default=None, max_length=20)
    invested: float | None = Field(default=None, ge=0)
    current_value: float | None = Field(default=None, ge=0)
    monthly_contribution: float | None = Field(default=None, ge=0)
    expected_return: float | None = Field(default=None, ge=-100, le=200)
    start_date: Optional[date] = None
    notes: str | None = Field(default=None, max_length=1000)


class DeadlineUpdate(BaseModel):
    done: bool | None = None
    title: str | None = None
    description: str | None = None
    amount: float | None = None
    due_date: date | None = None


class LoanCreate(BaseModel):
    person: str = Field(min_length=1, max_length=100)
    principal: float = Field(gt=0)
    start_date: date
    due_date: Optional[date] = None
    note: str = Field(default="", max_length=500)


class LoanUpdate(BaseModel):
    person: str | None = Field(default=None, min_length=1, max_length=100)
    principal: float | None = Field(default=None, gt=0)
    start_date: Optional[date] = None
    due_date: Optional[date] = None
    note: str | None = Field(default=None, max_length=500)


class LoanPaymentCreate(BaseModel):
    amount: float = Field(gt=0)
    date: date
    note: str = Field(default="", max_length=500)
