from dataclasses import dataclass


@dataclass
class Customer:
    id: int
    name: str
    email: str

    def as_row(self):
        return {"id": self.id, "name": self.name, "email": self.email}
