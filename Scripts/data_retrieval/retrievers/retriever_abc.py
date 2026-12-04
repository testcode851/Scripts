from abc import ABC, abstractmethod

class RetrieverABC(ABC):
    """
    An abstract base class to define retrievers. This version has been
    corrected to resolve internal conflicts and bugs.
    """
    def __init__(self):
        # The __init__ is simplified. Description and other metadata should be
        # handled by the concrete class itself as properties.
        pass

    @property
    @abstractmethod
    def description(self) -> str:
        """A brief description of what the retriever does."""
        pass

    @property
    @abstractmethod
    def retrieval_methods(self) -> dict:
        """
        An abstract property that must return a dictionary
        mapping action strings to their respective bound methods.
        """
        pass

    @property
    def supported_methods(self) -> set:
        """
        A concrete property that automatically returns the set of supported
        method names by inspecting the retrieval_methods dictionary.
        """
        return set(self.retrieval_methods.keys())

    def fetch_data(self, method: str, config: dict):
        """
        Base method that routes a fetch data call to the underlying
        concrete class's correct retrieval method.

        Parameters:
        - method (str): The method you want to use to retrieve data.
        - config (dict): Contains all arguments needed to execute the method.
        """
        if method not in self.supported_methods:
            raise ValueError(
                f"Method '{method}' is not valid for {self.__class__.__name__}. "
                f"Available methods: {list(self.supported_methods)}"
            )

        # Retrieve the bound method from the dictionary
        method_to_call = self.retrieval_methods[method]

        # Execute it, unpacking the config dictionary as keyword arguments
        return method_to_call(**config)
